param(
    [string]$ConfigPath = (Join-Path $PSScriptRoot 'bridge.local.json')
)

$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$remote = [uri]$config.server
if (-not $remote.IsAbsoluteUri -or
    ($remote.Scheme -ne 'https' -and -not ($remote.Scheme -eq 'http' -and $remote.IsLoopback)) -or
    $remote.UserInfo -or $remote.AbsolutePath -ne '/' -or $remote.Query -or $remote.Fragment) {
    throw 'The bridge server must be the HTTPS origin of the Kaia app.'
}
if ($config.bridgeToken -cnotmatch '^[A-Za-z0-9_-]{43,128}$') {
    throw 'Set a valid bridge token in the local configuration.'
}
$server = $remote.GetLeftPart([UriPartial]::Authority)
$headers = @{ Authorization = "Bearer $($config.bridgeToken)" }
$ollama = 'http://127.0.0.1:11436'
$worker = [guid]::NewGuid().ToString('N')
$availableModels = 'qwen4:35b-a3b-q4_K_M', 'qwen3.8:27b'

function Send-Json {
    param([string]$Url, [hashtable]$Data, [hashtable]$RequestHeaders = @{}, [int]$Timeout = 10)

    $json = $Data | ConvertTo-Json -Depth 8 -Compress
    Invoke-RestMethod -Uri $Url -Method Post -ContentType 'application/json; charset=utf-8' `
        -Headers $RequestHeaders -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec $Timeout `
        -DisableKeepAlive -MaximumRedirection 0
}

function Start-LocalOllama {
    try {
        Invoke-RestMethod -Uri "$ollama/api/version" -TimeoutSec 3 | Out-Null
        return
    } catch {
        if (-not $config.ollamaRoot) { throw 'Start Ollama on port 11436 or set ollamaRoot in the bridge configuration.' }
    }

    $runtimeRoot = (Resolve-Path -LiteralPath $config.ollamaRoot).Path
    $binary = Join-Path $runtimeRoot 'runtime\ollama.exe'
    $stderr = Join-Path $runtimeRoot 'bridge-ollama-error.log'
    $stdout = Join-Path $runtimeRoot 'bridge-ollama-output.log'
    if (-not (Test-Path -LiteralPath $binary)) { throw 'The configured Ollama runtime path is missing.' }
    $env:OLLAMA_HOST = '127.0.0.1:11436'
    $env:OLLAMA_MODELS = Join-Path $runtimeRoot 'models'
    $env:OLLAMA_NO_CLOUD = '1'
    $env:OLLAMA_IGPU_ENABLE = '1'
    $env:OLLAMA_CONTEXT_LENGTH = '8192'
    $env:OLLAMA_MAX_LOADED_MODELS = '1'
    Start-Process -FilePath $binary -ArgumentList 'serve' -WindowStyle Hidden `
        -RedirectStandardError $stderr -RedirectStandardOutput $stdout | Out-Null

    for ($attempt = 0; $attempt -lt 32; $attempt++) {
        try {
            Invoke-RestMethod -Uri "$ollama/api/version" -TimeoutSec 2 | Out-Null
            return
        } catch { Start-Sleep -Seconds 1 }
    }
    throw "Ollama did not start. See $stderr"
}

Start-LocalOllama
Write-Host "Kaia bridge is running for $server."
$wasConnected = $false
$imageModels = @()
$checkModelsAt = [DateTime]::MinValue
while ($true) {
    if ([DateTime]::UtcNow -ge $checkModelsAt) {
        $imageModels = @(foreach ($modelName in $availableModels) {
            try {
                $details = Send-Json "$ollama/api/show" @{ model = $modelName } @{} 2
                if ($details.capabilities -contains 'vision') { $modelName }
            } catch {
                # Models without verifiable vision support are left out of the image picker.
            }
        })
        $checkModelsAt = [DateTime]::UtcNow.AddSeconds(60)
    }
    try {
        $assignment = Send-Json "$server/bridge/poll" @{ worker = $worker; imageModels = $imageModels } $headers
        if (-not $wasConnected) { Write-Host 'Connected to Kaia.' }
        $wasConnected = $true
    } catch {
        if ([int]$_.Exception.Response.StatusCode -eq 401) { throw 'Kaia rejected the bridge token.' }
        if ($wasConnected) { Write-Warning "Kaia is temporarily unreachable ($($_.Exception.Status)). Reconnecting." }
        $wasConnected = $false
        Start-Sleep -Seconds 8
        continue
    }
    if (-not $assignment.job) {
        Start-Sleep -Seconds 4
        continue
    }

    $job = $assignment.job
    $result = @{ id = $job.id; worker = $worker }
    try {
        if ($job.model -cnotin $availableModels) { throw 'The model is outside the local allowlist.' }
        Start-LocalOllama
        $conversation = @($job.messages)
        $system = 'Your name is Kaia. You are the user''s local AI assistant.'
        if ($conversation[0].role -eq 'system') {
            $system += "`n`n$($conversation[0].content)"
            $conversation = @($conversation | Select-Object -Skip 1)
        }
        $request = @{
            model = $job.model
            messages = @(@{ role = 'system'; content = $system }) + $conversation
            stream = $false
            think = 'low'
            options = @{ num_ctx = 8192; num_predict = 1536 }
            keep_alive = '4m'
        }
        if ($assignment.partials -eq $true) {
            Add-Type -AssemblyName System.Net.Http
            $request.stream = $true
            $client = [Net.Http.HttpClient]::new()
            $client.Timeout = [TimeSpan]::FromSeconds(180)
            $body = [Net.Http.StringContent]::new(($request | ConvertTo-Json -Depth 8 -Compress), [Text.Encoding]::UTF8, 'application/json')
            $message = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$ollama/api/chat")
            $message.Content = $body
            $reader = $null
            $response = $null
            $deadline = [Diagnostics.Stopwatch]::StartNew()
            try {
                $response = $client.SendAsync($message, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
                $null = $response.EnsureSuccessStatusCode()
                $reader = [IO.StreamReader]::new($response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                $answer = [Text.StringBuilder]::new()
                $sequence = 0
                $lastUpdate = -1000
                $finished = $false
                while ($deadline.Elapsed.TotalSeconds -lt 180) {
                    $pendingLine = $reader.ReadLineAsync()
                    if (-not $pendingLine.Wait([Math]::Max(1, 180000 - [int]$deadline.ElapsedMilliseconds))) { break }
                    $line = $pendingLine.Result
                    if ($null -eq $line) { break }
                    if (-not $line) { continue }
                    $chunk = $line | ConvertFrom-Json
                    if ($chunk.error) { throw 'Ollama interrupted the reply.' }
                    $content = [string]$chunk.message.content
                    $space = [Math]::Min($content.Length, 8000 - $answer.Length)
                    if ($space -gt 0) { $null = $answer.Append($content.Substring(0, $space)) }
                    if ($chunk.done) { $finished = $true; break }
                    if ($space -gt 0 -and $deadline.ElapsedMilliseconds - $lastUpdate -ge 850) {
                        $sequence++
                        try {
                            Send-Json "$server/bridge/partial" @{
                                id = $job.id; worker = $worker; sequence = $sequence; text = $answer.ToString()
                            } $headers 2 | Out-Null
                        } catch {
                            # A later snapshot includes any text missed during this update.
                        }
                        $lastUpdate = $deadline.ElapsedMilliseconds
                    }
                }
                if (-not $finished) { throw 'Ollama did not finish the reply.' }
                $result.reply = $answer.ToString()
            } finally {
                if ($reader) { $reader.Dispose() }
                if ($response) { $response.Dispose() }
                $message.Dispose()
                $client.Dispose()
            }
        } else {
            $reply = Send-Json "$ollama/api/chat" $request @{} 180
            $result.reply = [string]$reply.message.content
        }
        if ([string]::IsNullOrWhiteSpace($result.reply)) { throw 'Ollama returned no answer.' }
    } catch {
        $result.error = $true
        Write-Warning 'Ollama could not complete a request.'
    }

    for ($attempt = 0; $attempt -lt 12; $attempt++) {
        try {
            Send-Json "$server/bridge/result" $result $headers | Out-Null
            break
        } catch {
            $code = [int]$_.Exception.Response.StatusCode
            if ($code -in 401, 404) { break }
            Start-Sleep -Seconds 4
        }
    }
}
