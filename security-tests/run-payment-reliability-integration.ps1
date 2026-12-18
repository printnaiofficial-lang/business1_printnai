[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$testConfig = & (Join-Path $PSScriptRoot "preflight.ps1") -PassThru
if ($null -eq $testConfig) { throw "Security test preflight did not return its validated configuration." }
if ($testConfig.Host -cne "127.0.0.1" -or $testConfig.Port -cne "27018" -or $testConfig.Database -cne "printnai_security_test") {
    throw "Razorpay integration test refused an unexpected database configuration."
}
& (Join-Path $PSScriptRoot "verify.ps1")

$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$testFile = Join-Path $root "server\src\services\razorpayPayment.integration.test.ts"
if (-not (Test-Path -LiteralPath $testFile -PathType Leaf)) { throw "The Razorpay integration test is missing." }
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node -or -not (Test-Path -LiteralPath $node.Source)) { throw "Node.js is unavailable." }
$tsxCandidates = @((Join-Path $root "node_modules\tsx\dist\cli.mjs"), (Join-Path $root "server\node_modules\tsx\dist\cli.mjs"))
$tsx = $tsxCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (-not $tsx) { throw "The existing local tsx executable is unavailable." }
$isolatedNode = Join-Path $PSScriptRoot "invoke-isolated-node.ps1"
if (-not (Test-Path -LiteralPath $isolatedNode -PathType Leaf)) { throw "The isolated Node launcher is missing." }
$testArguments = @($tsx, "--test", $testFile)
& $isolatedNode -NodePath $node.Source -WorkingDirectory $root -MongoUri ([string]$testConfig.MongoUri) -NodeArguments $testArguments

$reportScript = Join-Path $root "server\scripts\payment-reconciliation-report.mjs"
if (-not (Test-Path -LiteralPath $reportScript -PathType Leaf)) { throw "The read-only payment reconciliation report is missing." }
$reportArguments = @($tsx, $reportScript)
& $isolatedNode -NodePath $node.Source -WorkingDirectory $root -MongoUri ([string]$testConfig.MongoUri) -NodeArguments $reportArguments
