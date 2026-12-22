$ErrorActionPreference = "Stop"

$testConfig = & (Join-Path $PSScriptRoot "preflight.ps1") -PassThru
$containerName = "printnai-security-test-mongo-rs0"
$composeFile = Join-Path $PSScriptRoot "compose.yaml"

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker CLI is required; no container was started."
}

$contextOutput = & docker context show 2>$null
$contextExitCode = $LASTEXITCODE
if ($contextExitCode -ne 0) {
    throw "Unable to verify the Docker context; no container was started."
}
$contextName = ($contextOutput -join "").Trim()
if ([string]::IsNullOrWhiteSpace($contextName)) {
    throw "Docker returned an empty context; no container was started."
}
if ($contextName -cne "desktop-linux") {
    throw "Only the desktop-linux Docker context is allowed; no container was started."
}

$endpointOutput = & docker context inspect $contextName --format '{{.Endpoints.docker.Host}}' 2>$null
$endpointExitCode = $LASTEXITCODE
if ($endpointExitCode -ne 0) {
    throw "Unable to verify the Docker endpoint; no container was started."
}
$dockerEndpoint = ($endpointOutput -join "").Trim()
if ($dockerEndpoint -cne "npipe:////./pipe/dockerDesktopLinuxEngine") {
    throw "Only the expected local Docker Desktop endpoint is allowed; no container was started."
}
$localDocker = $dockerEndpoint.StartsWith("npipe:") -or
    $dockerEndpoint.StartsWith("unix://") -or
    $dockerEndpoint -match "^tcp://(localhost|127\.0\.0\.1)(:\d+)?(/.*)?$"
if (-not $localDocker) {
    throw "Only a verified local Docker endpoint is allowed; no container was started."
}

& docker info --format "{{.ServerVersion}}" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "Docker daemon is unavailable; no container was started."
}

if (-not (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue)) {
    throw "Cannot verify whether host port 27018 is free; no container was started."
}
$portListeners = @(
    Get-NetTCPConnection -State Listen -LocalPort 27018 -ErrorAction SilentlyContinue
)
if ($portListeners.Count -gt 0) {
    throw "Host port 27018 is already in use; no container was started."
}

$containerNames = @(
    & docker ps -a --format "{{.Names}}"
)
if ($LASTEXITCODE -ne 0) {
    throw "Unable to inspect Docker containers; no container was started."
}
if ($containerNames -contains $containerName) {
    throw "The reserved test container name already exists; inspect it manually. No container was changed."
}

& docker compose `
    --project-name printnai-security-tests-rs0 `
    --file $composeFile `
    --env-file $testConfig.ConfigPath `
    config --quiet
if ($LASTEXITCODE -ne 0) {
    throw "Docker Compose configuration validation failed; no container was started."
}

& docker compose `
    --project-name printnai-security-tests-rs0 `
    --file $composeFile `
    --env-file $testConfig.ConfigPath `
    up --detach --no-deps mongodb
if ($LASTEXITCODE -ne 0) {
    throw "The dedicated test container could not be started."
}

$pinged = $false
for ($attempt = 0; $attempt -lt 30; $attempt += 1) {
    $pingOutput = & docker exec $containerName `
        mongosh --quiet `
        "mongodb://127.0.0.1:27018/admin" `
        --eval 'print(db.runCommand({ ping: 1 }).ok)' 2>$null
    if ($LASTEXITCODE -eq 0 -and (($pingOutput -join "").Trim() -eq "1")) {
        $pinged = $true
        break
    }
    Start-Sleep -Seconds 1
}
if (-not $pinged) {
    throw "The dedicated MongoDB container did not become ready; replica-set initialization was not attempted."
}

$initializeReplicaSet = 'const hello=db.adminCommand({hello:1});if(hello.setName){if(hello.setName!==String.fromCharCode(114,115,48))quit(20)}else{const result=rs.initiate({_id:String.fromCharCode(114,115,48),members:[{_id:0,host:String.fromCharCode(49,50,55,46,48,46,48,46,49,58,50,55,48,49,56)}]});if(result.ok!==1)quit(21)}'
$initializeOutput = & docker exec $containerName `
    mongosh --quiet `
    "mongodb://127.0.0.1:27018/admin" `
    --eval $initializeReplicaSet
if ($LASTEXITCODE -ne 0) {
    throw "The dedicated MongoDB instance could not be initialized as replica set rs0."
}

$primaryReady = $false
for ($attempt = 0; $attempt -lt 30; $attempt += 1) {
    $helloOutput = & docker exec $containerName `
        mongosh --quiet `
        "mongodb://127.0.0.1:27018/admin" `
        --eval 'const h=db.adminCommand({hello:1});print(h.setName||String.fromCharCode());print(h.isWritablePrimary===true)' 2>$null
    $helloLines = @($helloOutput | ForEach-Object { $_.Trim() })
    if ($LASTEXITCODE -eq 0 -and $helloLines.Count -ge 2 -and $helloLines[0] -ceq "rs0" -and $helloLines[1] -ceq "true") {
        $primaryReady = $true
        break
    }
    Start-Sleep -Seconds 1
}
if (-not $primaryReady) {
    throw "Replica set rs0 did not elect its primary."
}

& (Join-Path $PSScriptRoot "verify.ps1")
if ($LASTEXITCODE -ne 0) {
    throw "The dedicated replica-set verification failed."
}
Write-Output "Started only the dedicated rs0 replica-set container: $containerName"
