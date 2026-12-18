$ErrorActionPreference = "Stop"

$testConfig = & (Join-Path $PSScriptRoot "preflight.ps1") -PassThru
$containerName = "printnai-security-test-mongo"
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
    --project-name printnai-security-tests `
    --file $composeFile `
    --env-file $testConfig.ConfigPath `
    config --quiet
if ($LASTEXITCODE -ne 0) {
    throw "Docker Compose configuration validation failed; no container was started."
}

& docker compose `
    --project-name printnai-security-tests `
    --file $composeFile `
    --env-file $testConfig.ConfigPath `
    up --detach --no-deps mongodb
if ($LASTEXITCODE -ne 0) {
    throw "The dedicated test container could not be started."
}

Write-Output "Started only the dedicated container: $containerName"
