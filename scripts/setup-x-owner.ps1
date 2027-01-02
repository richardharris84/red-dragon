param([switch]$Authorize)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    throw 'This setup script requires Windows DPAPI. Use the documented private environment-file setup on other systems.'
}

$privateDirectory = Join-Path $env:LOCALAPPDATA 'RedDragonIsles\X'
$credentialPath = Join-Path $privateDirectory 'owner.credential.xml'
$tokenPath = Join-Path $privateDirectory 'tokens.json'

if (-not $Authorize) {
    if (Test-Path -LiteralPath $credentialPath) {
        $replace = Read-Host 'Replace the existing saved X app credentials? Type YES to continue'
        if ($replace -cne 'YES') {
            Write-Host 'Existing credentials were not changed.'
            return
        }
    }
    $clientId = (Read-Host 'X OAuth 2.0 Client ID').Trim()
    $clientSecret = Read-Host 'X OAuth 2.0 Client Secret (hidden)' -AsSecureString
    if (-not $clientId -or $clientSecret.Length -eq 0) {
        throw 'Both Client ID and Client Secret are required. Nothing was saved.'
    }

    New-Item -ItemType Directory -Path $privateDirectory -Force | Out-Null
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $acl = [System.Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($identity.User)
    $acl.SetAccessRuleProtection($true, $false)
    $inheritance = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $propagation = [System.Security.AccessControl.PropagationFlags]::None
    foreach ($sid in @($identity.User, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
            $sid, [System.Security.AccessControl.FileSystemRights]::FullControl,
            $inheritance, $propagation, [System.Security.AccessControl.AccessControlType]::Allow
        )
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $privateDirectory -AclObject $acl

    $credential = [System.Management.Automation.PSCredential]::new($clientId, $clientSecret)
    $temporary = Join-Path $privateDirectory ('owner.' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        $credential | Export-Clixml -LiteralPath $temporary
        Move-Item -LiteralPath $temporary -Destination $credentialPath -Force
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
        $clientSecret.Dispose()
    }
    Write-Host 'App credentials saved with Windows DPAPI encryption and private directory permissions.'
    Write-Host 'Only your Windows account on this computer can decrypt the saved secret.'
    Write-Host 'Next run: .\scripts\setup-x-owner.ps1 -Authorize'
    return
}

if (-not (Test-Path -LiteralPath $credentialPath -PathType Leaf)) {
    throw 'No saved credentials. Run .\scripts\setup-x-owner.ps1 first.'
}
$credential = Import-Clixml -LiteralPath $credentialPath
if ($credential -isnot [System.Management.Automation.PSCredential]) {
    throw 'Invalid credential file. Run setup again.'
}

$values = @{
    X_CLIENT_ID = $credential.UserName
    X_CLIENT_SECRET = $credential.GetNetworkCredential().Password
    X_TOKEN_PATH = $tokenPath
    X_REDIRECT_URI = 'http://127.0.0.1:8787/callback'
}
$previous = @{}
try {
    foreach ($name in $values.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $values[$name], 'Process')
    }
    & node (Join-Path $PSScriptRoot 'authorize-x.js')
    if ($LASTEXITCODE -ne 0) { throw 'X owner authorization failed. Check app settings and try again.' }
    Write-Host "Private OAuth token file: $tokenPath"
    Write-Host 'No post was sent. Transfer tokens through a secure operator-controlled channel before enabling Render.'
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
    $values.Clear()
}
