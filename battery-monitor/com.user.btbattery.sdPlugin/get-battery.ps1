# Bluetooth機器のバッテリー残量をJSONで出力する
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$batteryKey = '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2'

$devices = @(Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue |
    Where-Object { $_.InstanceId -like 'BTH*' } |
    ForEach-Object {
        $p = Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName $batteryKey -ErrorAction SilentlyContinue
        if ($p -and $null -ne $p.Data -and $p.Type -ne 'Empty') {
            [pscustomobject]@{ name = [string]$_.FriendlyName; battery = [int]$p.Data }
        }
    } | Sort-Object name -Unique)

if ($devices.Count -eq 0) { Write-Output '[]' }
else { Write-Output (ConvertTo-Json -InputObject $devices -Compress) }
