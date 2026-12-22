$ErrorActionPreference = "Stop"

$containerName = "printnai-security-test-mongo-rs0"

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker CLI is required to stop the dedicated test container."
}

$contextName = (& docker context show 2>$null | Select-Object -First 1)
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($contextName)) {
    throw "Unable to verify the Docker context."
}
$dockerEndpoint = (
    & docker context inspect $contextName --format '{{(index .Endpoints "docker").Host}}' 2>$null
) -join ""
if ($LASTEXITCODE -ne 0) {
    throw "Unable to verify the Docker endpoint."
}
$localDocker = $dockerEndpoint.StartsWith("npipe:") -or
    $dockerEndpoint.StartsWith("unix://") -or
    $dockerEndpoint -match "^tcp://(localhost|127\.0\.0\.1)(:\d+)?(/.*)?$"
if (-not $localDocker) {
    throw "Only a verified local Docker endpoint is allowed."
}

& docker info --format "{{.ServerVersion}}" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw "Docker daemon is unavailable."
}

$containerNames = @(
    & docker ps -a --format "{{.Names}}"
)
if ($LASTEXITCODE -ne 0) {
    throw "Unable to inspect Docker containers."
}
if ($containerNames -notcontains $containerName) {
    Write-Output "Dedicated test container is absent; nothing was stopped."
    exit 0
}

$label = & docker inspect --format '{{index .Config.Labels "com.printnai.security-test"}}' $containerName 2>$null
if ($LASTEXITCODE -ne 0 -or $label -cne "printnai-security-tests-rs0") {
    throw "Container identity could not be confirmed; nothing was stopped."
}

& docker stop $containerName
if ($LASTEXITCODE -ne 0) {
    throw "Failed to stop the dedicated test container."
}

Write-Output "Stopped only the dedicated container: $containerName"
