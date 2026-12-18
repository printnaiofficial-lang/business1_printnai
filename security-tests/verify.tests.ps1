$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "verify.ps1")

function Assert-Throws([scriptblock]$Action, [string]$CaseName) {
    try {
        & $Action
    } catch {
        Write-Output "PASS $CaseName"
        return
    }
    throw "Expected rejection did not occur: $CaseName"
}

$originalDockerHost = [Environment]::GetEnvironmentVariable("DOCKER_HOST")
$originalDockerContext = [Environment]::GetEnvironmentVariable("DOCKER_CONTEXT")
try {
    Remove-Item Env:DOCKER_HOST -ErrorAction SilentlyContinue
    Remove-Item Env:DOCKER_CONTEXT -ErrorAction SilentlyContinue
    Assert-ApprovedDockerEndpointEnvironment
    Assert-ExpectedDockerEndpoint "npipe:////./pipe/dockerDesktopLinuxEngine"
    Write-Output "PASS normal approved Docker Desktop context and endpoint"

    $env:DOCKER_HOST = "tcp://unexpected.invalid:2375"
    Assert-Throws { Assert-ApprovedDockerEndpointEnvironment } "DOCKER_HOST override rejected"

    Remove-Item Env:DOCKER_HOST -ErrorAction SilentlyContinue
    $env:DOCKER_CONTEXT = "default"
    Assert-Throws { Assert-ApprovedDockerEndpointEnvironment } "unexpected DOCKER_CONTEXT rejected"

    $env:DOCKER_HOST = "tcp://unexpected.invalid:2375"
    Assert-Throws { Assert-ApprovedDockerEndpointEnvironment } "both endpoint overrides rejected"

    Assert-Throws {
        Assert-ExpectedDockerEndpoint "tcp://unexpected.invalid:2375"
    } "unexpected Docker endpoint rejected"
} finally {
    if ($null -eq $originalDockerHost) { Remove-Item Env:DOCKER_HOST -ErrorAction SilentlyContinue }
    else { $env:DOCKER_HOST = $originalDockerHost }
    if ($null -eq $originalDockerContext) { Remove-Item Env:DOCKER_CONTEXT -ErrorAction SilentlyContinue }
    else { $env:DOCKER_CONTEXT = $originalDockerContext }
}
