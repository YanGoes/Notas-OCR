# =============================================================================
# SUBIDA DIARIA PARA O GITHUB (todo dia as 20h, pela tarefa "VMac Backup Git")
# =============================================================================
#
# - Confere se ha alteracoes no projeto. Sem alteracao: nao faz nada.
# - Com alteracao: cria um commit "Backup automatico" e sobe para o GitHub (main).
# - Se o GitHub tiver novidade de outro computador, junta antes de subir.
#   Se nao der para juntar sozinho (conflito), sobe para um ramo separado
#   "backup-automatico/AAAA-MM-DD-HHMM": nada se perde, e o log avisa.
# - TRAVA: se aparecer na lista algo sensivel (token, .env, config.json,
#   pessoas.json, banco .db, sessao do WhatsApp, pasta dados/) ou arquivo
#   maior que 20 MB, NAO sobe nada e registra o motivo no log.
#
# Log: 01-COLETOR-WHATSAPP\dados\logs\backup-git.log
# Texto sem acentos de proposito: o PowerShell 5.1 le .ps1 como ANSI.
# =============================================================================

$ErrorActionPreference = "Continue"
$coletor = Split-Path -Parent $PSScriptRoot
$raiz = Split-Path -Parent $coletor
$logs = Join-Path $coletor "dados\logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$log = Join-Path $logs "backup-git.log"

function Registrar([string]$texto) {
    Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $texto) -Encoding UTF8
}
function Rodar-Git([string[]]$argumentos) {
    $saida = & git -C $raiz @argumentos 2>&1
    $script:codigo = $LASTEXITCODE
    return ($saida | Out-String).Trim()
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Registrar "ERRO: git nao encontrado"; exit 1 }
if (-not (Test-Path (Join-Path $raiz ".git"))) { Registrar "ERRO: $raiz nao e um repositorio git"; exit 1 }

# Rebase ou merge interrompido de antes: nao mexe, so avisa.
if ((Test-Path (Join-Path $raiz ".git\rebase-merge")) -or (Test-Path (Join-Path $raiz ".git\rebase-apply")) -or (Test-Path (Join-Path $raiz ".git\MERGE_HEAD"))) {
    Registrar "ERRO: ha um rebase/merge pela metade no repositorio; resolva antes (nada foi subido)"
    exit 1
}

$null = Rodar-Git @("add", "-A")
$lista = Rodar-Git @("diff", "--cached", "--name-only")
if (-not $lista) { Registrar "sem alteracoes: nada para subir"; exit 0 }
$arquivos = $lista -split "`r?`n" | Where-Object { $_ }

# Trava de seguranca
$proibido = '(^|/)(\.env(\..*)?|config\.json|pessoas\.json[^/]*|tokens?[^/]*\.json|[^/]*\.(db|db-wal|db-shm|pem|pfx|p12|key))$|(^|/)(dados|\.baileys_sessao|\.whatsapp_sessao|_backup[^/]*|navegador-conta-azul[^/]*)/'
$perigosos = @($arquivos | Where-Object { $_ -match $proibido -and $_ -notmatch '\.exemplo\.json$' })
$grandes = @($arquivos | Where-Object { $f = Join-Path $raiz $_; (Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).Length -gt 20MB })
if ($perigosos.Count -or $grandes.Count) {
    $null = Rodar-Git @("reset", "-q")
    Registrar ("BLOQUEADO (nada subiu): sensiveis=[{0}] grandes=[{1}]. Ajuste o .gitignore." -f ($perigosos -join ", "), ($grandes -join ", "))
    exit 2
}

$mensagem = "Backup automatico {0} ({1} arquivo(s))" -f (Get-Date -Format "dd/MM/yyyy HH:mm"), $arquivos.Count
$saida = Rodar-Git @("commit", "-q", "-m", $mensagem)
if ($script:codigo -ne 0) { Registrar "ERRO no commit: $saida"; exit 1 }

$saida = Rodar-Git @("fetch", "-q", "origin")
if ($script:codigo -ne 0) { Registrar "commit feito, mas sem acesso ao GitHub (fetch): $saida. Sobe na proxima vez."; exit 1 }

$null = Rodar-Git @("merge-base", "--is-ancestor", "origin/main", "HEAD")
if ($script:codigo -ne 0) {
    # Outro computador subiu coisas: junta as nossas por cima.
    $saida = Rodar-Git @("rebase", "-q", "origin/main")
    if ($script:codigo -ne 0) {
        $null = Rodar-Git @("rebase", "--abort")
        $ramo = "backup-automatico/" + (Get-Date -Format "yyyy-MM-dd-HHmm")
        $saida = Rodar-Git @("push", "-q", "origin", "HEAD:refs/heads/$ramo")
        if ($script:codigo -eq 0) { Registrar "CONFLITO com o GitHub: alteracoes salvas no ramo $ramo (main nao mudou). Junte os dois a mao." }
        else { Registrar "CONFLITO e falha ao subir o ramo ${ramo}: $saida" }
        exit 3
    }
}

$saida = Rodar-Git @("push", "-q", "origin", "HEAD:main")
if ($script:codigo -ne 0) { Registrar "ERRO ao subir para o GitHub: $saida (o commit ficou guardado aqui; sobe na proxima vez)"; exit 1 }
Registrar ("subido para o GitHub: {0} | {1}" -f $mensagem, (($arquivos | Select-Object -First 15) -join ", "))
exit 0
