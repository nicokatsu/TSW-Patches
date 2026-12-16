$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
Push-Location -LiteralPath $PSScriptRoot
try {
    if ($args.Count -gt 0 -and $args[0] -eq 'test') {
        $testArgs = @($args | Select-Object -Skip 1)
        & bun test @testArgs
    } elseif ($args.Count -gt 0 -and $args[0] -eq 'install' -and
              -not ($args -match '^--documents(=|$)')) {
        # The Windows known folder follows localized and redirected Documents paths.
        $documents = [Environment]::GetFolderPath('MyDocuments')
        # Pass the path separately so Windows PowerShell preserves spaces.
        & bun run tswfix/cli.ts --documents $documents @args
    } else {
        & bun run tswfix/cli.ts @args
    }
    $result = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $result
