[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

$testConfig = & (Join-Path $PSScriptRoot "preflight.ps1") -PassThru
if (
    $null -eq $testConfig -or
    $testConfig.Host -cne "127.0.0.1" -or
    $testConfig.Port -cne "27018" -or
    $testConfig.Database -cne "printnai_security_test"
) {
    throw "Order idempotency test refused an unexpected database configuration."
}

& (Join-Path $PSScriptRoot "verify.ps1")

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$testFile = Join-Path `
    $repositoryRoot `
    "server\src\routes\orders.idempotency.integration.test.ts"
if (-not (Test-Path -LiteralPath $testFile -PathType Leaf)) {
    throw "The order idempotency integration test is missing."
}

$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand -or -not (Test-Path -LiteralPath $nodeCommand.Source)) {
    throw "The existing Node.js executable is unavailable."
}

$tsxCandidates = @(
    (Join-Path $repositoryRoot "node_modules\tsx\dist\cli.mjs"),
    (Join-Path $repositoryRoot "server\node_modules\tsx\dist\cli.mjs")
)
$tsxCli = $tsxCandidates |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
    Select-Object -First 1
if (-not $tsxCli) {
    throw "The existing local tsx executable is unavailable."
}

$isolatedNode = Join-Path $PSScriptRoot "invoke-isolated-node.ps1"
if (-not (Test-Path -LiteralPath $isolatedNode -PathType Leaf)) {
    throw "The isolated Node launcher is missing."
}
$testArguments = @($tsxCli, "--test", $testFile)
& $isolatedNode -NodePath $nodeCommand.Source -WorkingDirectory $repositoryRoot -MongoUri ([string]$testConfig.MongoUri) -NodeArguments $testArguments
