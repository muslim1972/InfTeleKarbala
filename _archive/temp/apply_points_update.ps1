$pw = $env:VPS_PW
if (-not $pw) {
    $pw = [Environment]::GetEnvironmentVariable('VPS_PW', 'User')
}
& 'C:\Program Files\PuTTY\pscp.exe' -batch -pw $pw d:\InfTeleKarbala\_archive\temp\update_incentive_points.sql muslim@10.56.3.3:/tmp/update_points.sql
& 'C:\Program Files\PuTTY\plink.exe' -batch -pw $pw muslim@10.56.3.3 'docker exec -i supabase-db psql -U postgres -d postgres < /tmp/update_points.sql'
