param()

$ErrorActionPreference = "Stop"

function Assert-ApprovedDockerEndpointEnvironment {
    param(
        [AllowNull()][string]$DockerHost = [Environment]::GetEnvironmentVariable("DOCKER_HOST"),
        [AllowNull()][string]$DockerContext = [Environment]::GetEnvironmentVariable("DOCKER_CONTEXT")
    )

    if (-not [string]::IsNullOrWhiteSpace($DockerHost)) {
        throw "DOCKER_HOST overrides are not permitted by the security-test verifier. Clear the override and rerun."
    }
    if (-not [string]::IsNullOrWhiteSpace($DockerContext) -and $DockerContext -cne "desktop-linux") {
        throw "DOCKER_CONTEXT must be unset or desktop-linux for security-test verification."
    }
}

function Assert-ExpectedDockerEndpoint([string]$Endpoint) {
    if ($Endpoint -cne "npipe:////./pipe/dockerDesktopLinuxEngine") {
        throw "Only the expected local Docker Desktop endpoint is allowed."
    }
}

function Invoke-IsolatedDockerVerification {
    Assert-ApprovedDockerEndpointEnvironment

    $testConfig = & (Join-Path $PSScriptRoot "preflight.ps1") -PassThru
    $containerName = "printnai-security-test-mongo-rs0"

    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        throw "Docker CLI is required to verify the dedicated test container."
    }

    $contextOutput = & docker context show 2>$null
    $contextExitCode = $LASTEXITCODE
    $contextName = ($contextOutput -join "").Trim()
    if ($contextExitCode -ne 0 -or $contextName -cne "desktop-linux") {
        throw "Only the desktop-linux Docker context is allowed."
    }
    $dockerEndpoint = (
        & docker context inspect $contextName --format '{{.Endpoints.docker.Host}}' 2>$null
    ) -join ""
    $endpointExitCode = $LASTEXITCODE
    if ($endpointExitCode -ne 0) {
        throw "Unable to verify the configured Docker endpoint."
    }
    Assert-ExpectedDockerEndpoint $dockerEndpoint

    & docker info --format "{{.ServerVersion}}" 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "Docker daemon is unavailable."
    }

    $containerJson = & docker inspect $containerName 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "Unable to inspect the dedicated test container."
    }
    $container = (($containerJson -join "`n") | ConvertFrom-Json)[0]
    $publishedPorts = @(
        $container.NetworkSettings.Ports.PSObject.Properties |
            Where-Object { $null -ne $_.Value }
    )
    $mongoBindings = @($container.NetworkSettings.Ports."27018/tcp")
    if (
        $container.Name -cne "/$containerName" -or
        $container.Config.Image -cne "mongo:8.0" -or
        -not $container.State.Running -or
        $container.Config.Labels.'com.printnai.security-test' -cne "printnai-security-tests-rs0" -or
        $container.Config.Labels.'com.docker.compose.project' -cne "printnai-security-tests-rs0" -or
        $container.Config.Labels.'com.docker.compose.service' -cne "mongodb" -or
        $publishedPorts.Count -ne 1 -or
        $publishedPorts[0].Name -cne "27018/tcp" -or
        $mongoBindings.Count -ne 1 -or
        $mongoBindings[0].HostIp -cne "127.0.0.1" -or
        $mongoBindings[0].HostPort -cne "27018"
    ) {
        throw "The dedicated container identity, labels, state, or port binding is unexpected."
    }

    if (-not (Get-Command Test-NetConnection -ErrorAction SilentlyContinue)) {
        throw "Cannot verify the test port on this host."
    }
    $portIsOpen = Test-NetConnection `
        -ComputerName "127.0.0.1" `
        -Port 27018 `
        -InformationLevel Quiet `
        -WarningAction SilentlyContinue
    if (-not $portIsOpen) {
        throw "The dedicated test port is not accepting local connections."
    }

    $databaseResult = & docker exec $containerName `
        mongosh --quiet `
        "mongodb://127.0.0.1:27018/$($testConfig.Database)" `
        --eval 'print(db.getName());print(db.runCommand({ping:1}).ok);print(db.adminCommand({hello:1}).setName||String.fromCharCode());'
    $databaseExitCode = $LASTEXITCODE
    $databaseLines = @(
        $databaseResult |
            Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
            ForEach-Object { $_.Trim() }
    )
    if (
        $databaseExitCode -ne 0 -or
        $databaseLines.Count -ne 3 -or
        $databaseLines[0] -cne "printnai_security_test" -or
        $databaseLines[1] -cne "1" -or
        $databaseLines[2] -cne "rs0"
    ) {
        throw "The dedicated container did not verify test database printnai_security_test on replica set rs0."
    }

    Write-Output "Verified the dedicated local container and test database."
}

if ($MyInvocation.InvocationName -ne ".") {
    Invoke-IsolatedDockerVerification
}
