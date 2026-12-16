$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
Push-Location -LiteralPath $PSScriptRoot
try {
    if ($args.Count -gt 0 -and $args[0] -eq 'test') {
        $testArgs = @($args | Select-Object -Skip 1)
        & bun test @testArgs
    } else {
        & bun run tswfix/cli.ts @args
    }
    $result = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $result
