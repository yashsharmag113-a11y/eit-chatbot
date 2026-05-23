param(
  [string]$WordPressUrl = "",
  [string]$BusinessName = ""
)

Write-Host "OpenAI + WordPress chatbot setup" -ForegroundColor Cyan
Write-Host "Paste your OpenAI Secret key below. It will be saved only in .env." -ForegroundColor Yellow

$secureKey = Read-Host "OpenAI Secret key" -AsSecureString
$plainKey = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
  [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
)

if ([string]::IsNullOrWhiteSpace($WordPressUrl)) {
  $WordPressUrl = Read-Host "WordPress website URL"
}

if ([string]::IsNullOrWhiteSpace($BusinessName)) {
  $BusinessName = Read-Host "Business name"
}

$envContent = @"
OPENAI_API_KEY=$plainKey
OPENAI_MODEL=gpt-5.5
WORDPRESS_URL=$WordPressUrl
BUSINESS_NAME=$BusinessName
BOT_NAME=Website Assistant
BOT_PRIMARY_COLOR=#146C94
BOT_ACCENT_COLOR=#F6B17A
PORT=3000
"@

Set-Content -Path ".env" -Value $envContent -Encoding UTF8
Write-Host ".env file created successfully." -ForegroundColor Green
Write-Host "Next: run npm run sync, then npm start." -ForegroundColor Cyan
