# Registra (o, con -Quitar, elimina) la tarea programada «PlanEstudioSync» del usuario actual.
# La tarea ejecuta «node tools/sync.mjs» cada 15 minutos y al iniciar sesión, sin ventanas.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\registrar-tarea.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\registrar-tarea.ps1 -Minutos 10
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools\registrar-tarea.ps1 -Quitar
#
# No pide contraseña ni permisos de administrador: la tarea se registra para tu usuario, con el
# tipo de inicio de sesión «interactivo» (solo se ejecuta mientras tienes la sesión abierta) y
# con privilegios normales. Por eso mismo puede usar tu sesión de GitHub CLI, que guarda el token
# en el almacén de credenciales de tu usuario.
#
# POR QUE NO PARPADEA NINGUNA VENTANA
# node.exe es un programa de consola. Si el Programador de tareas lo lanza directamente en tu
# sesión, Windows le crea una consola nueva, es decir, una ventana negra que aparece y desaparece
# cada 15 minutos. Para evitarlo, lo que la tarea lanza es conhost.exe (el propio anfitrión de
# consolas de Windows) con la opción --headless:
#
#     conhost.exe --headless "C:\...\node.exe" "C:\...\tools\sync.mjs" --gh "C:\...\gh.exe"
#
# conhost.exe no es un programa de consola (así que a él Windows no le abre ninguna ventana) y, con
# --headless, crea para node una consola «sin cabeza»: una consola de verdad, con su entrada y su
# salida, pero que nunca llega a crear ventana. Es el mismo mecanismo (pseudoconsola) que usan los
# terminales modernos, y viene con Windows 10 (versión 1809 o posterior) y Windows 11. Todo lo que
# sigue al primer argumento que conhost no reconoce como suyo es la orden que ejecuta dentro.
# Se han descartado las alternativas habituales: «ejecutar tanto si el usuario inició sesión como
# si no» obliga a guardar la contraseña; un lanzador en VBScript depende de un componente que
# Windows está retirando; y «powershell -WindowStyle Hidden» sigue enseñando la ventana un instante.
# Efecto secundario: el Programador de tareas ve el código de salida de conhost, no el de node;
# para saber cómo ha ido cada ejecución hay que mirar local\sync.log.
#
# Las rutas de node.exe y gh.exe se buscan AHORA y se guardan completas en la tarea, para que no
# dependa del PATH que tenga la tarea cuando se ejecute. Si actualizas o mueves Node o GitHub CLI,
# o mueves la carpeta del proyecto, vuelve a ejecutar este script (sustituye la tarea anterior).
# (Si la ruta guardada de gh.exe deja de valer, el sincronizador prueba con el «gh» del PATH.)
#
# CODIFICACION DE ESTE ARCHIVO: UTF-8 CON marca BOM. Windows PowerShell 5.1 lee como «ANSI» los
# scripts sin BOM y entonces las tildes de los mensajes salen rotas. Si lo editas, consérvala.

[CmdletBinding()]
param(
    # Elimina la tarea en lugar de registrarla.
    [switch]$Quitar,

    # Cada cuántos minutos se sincroniza.
    [ValidateRange(1, 1440)]
    [int]$Minutos = 15
)

$ErrorActionPreference = 'Stop'

$NombreTarea = 'PlanEstudioSync'

# Ruta completa de un programa del PATH, o $null si no está.
function Find-Programa {
    param([Parameter(Mandatory = $true)][string]$Nombre)

    $encontrado = Get-Command -Name $Nombre -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($null -eq $encontrado) { return $null }
    return $encontrado.Path
}

# Entre comillas dobles, para que una ruta con espacios o tildes llegue entera como un solo
# argumento. (Una ruta de Windows no puede contener comillas dobles, así que no hay nada que escapar.)
function ConvertTo-Entrecomillado {
    param([Parameter(Mandatory = $true)][string]$Ruta)

    return '"' + $Ruta + '"'
}

# Construye en memoria la definición de la tarea (no registra nada).
function New-DefinicionTarea {
    param(
        [string]$Lanzador,                                  # conhost.exe, o vacío para lanzar node directamente
        [Parameter(Mandatory = $true)][string]$Node,
        [Parameter(Mandatory = $true)][string]$Guion,
        [string]$Gh,
        [Parameter(Mandatory = $true)][string]$Carpeta,
        [Parameter(Mandatory = $true)][string]$Usuario,
        [Parameter(Mandatory = $true)][int]$Minutos,
        [bool]$AlIniciarSesion = $true
    )

    $argumentos = @()
    if ($Lanzador) {
        $programa = $Lanzador
        $argumentos += '--headless'
        $argumentos += ConvertTo-Entrecomillado -Ruta $Node
    }
    else {
        $programa = $Node
    }
    $argumentos += ConvertTo-Entrecomillado -Ruta $Guion
    if ($Gh) {
        $argumentos += '--gh'
        $argumentos += ConvertTo-Entrecomillado -Ruta $Gh
    }
    if ($programa.Contains(' ')) { $programa = ConvertTo-Entrecomillado -Ruta $programa }

    # La carpeta de trabajo va SIN comillas: el Programador de tareas no las admite ahí.
    $accion = New-ScheduledTaskAction -Execute $programa -Argument ($argumentos -join ' ') -WorkingDirectory $Carpeta

    # Sin -RepetitionDuration la repetición no caduca.
    $cadaRato = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $Minutos)
    $disparadores = @($cadaRato)
    if ($AlIniciarSesion) {
        $alEntrar = New-ScheduledTaskTrigger -AtLogOn -User $Usuario
        $alEntrar.Delay = 'PT1M'    # un minuto de margen para que haya red
        $disparadores += $alEntrar
    }

    $ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)

    # Interactivo y sin elevar: ni contraseña guardada ni permisos de administrador.
    $principal = New-ScheduledTaskPrincipal -UserId $Usuario -LogonType Interactive -RunLevel Limited

    return New-ScheduledTask -Action $accion -Trigger $disparadores -Settings $ajustes -Principal $principal `
        -Description 'Plan de estudio: sincroniza los planes de cada asignatura con el repositorio de datos.'
}

# ---------- quitar ----------

$existente = Get-ScheduledTask -TaskName $NombreTarea -ErrorAction SilentlyContinue

if ($Quitar) {
    if ($null -eq $existente) {
        Write-Host "No hay ninguna tarea «${NombreTarea}» registrada: no hay nada que quitar."
    }
    else {
        Unregister-ScheduledTask -TaskName $NombreTarea -Confirm:$false
        Write-Host "Tarea «${NombreTarea}» eliminada. Ya no se sincroniza sola."
    }
    return
}

# ---------- comprobaciones ----------

$carpetaProyecto = Split-Path -Parent $PSScriptRoot
$guion = Join-Path $PSScriptRoot 'sync.mjs'
$config = Join-Path (Join-Path $carpetaProyecto 'local') 'sync.config.json'
$registro = Join-Path (Join-Path $carpetaProyecto 'local') 'sync.log'

if (-not (Test-Path -LiteralPath $guion -PathType Leaf)) {
    throw "No encuentro «${guion}». Este script tiene que estar en la carpeta tools del proyecto, junto a sync.mjs."
}

$node = Find-Programa -Nombre 'node.exe'
if ($null -eq $node) {
    throw 'No encuentro node.exe. Instala Node.js (por ejemplo: winget install OpenJS.NodeJS.LTS), abre una ventana nueva de PowerShell y vuelve a ejecutar este script.'
}
if ($node -like '*\fnm_multishells\*') {
    # fnm pone en el PATH una carpeta temporal distinta en cada ventana: se guarda la carpeta real.
    $carpetaNode = Get-Item -LiteralPath (Split-Path -Parent $node)
    $destino = $carpetaNode.Target | Select-Object -First 1
    if ($destino) { $node = Join-Path $destino 'node.exe' }
}
$versionNode = (& $node --version | Select-Object -First 1)
if ($versionNode -match '^v(\d+)\.' -and [int]$Matches[1] -lt 22) {
    Write-Warning "Tienes Node $versionNode y el sincronizador está probado con Node 24. Si falla, actualiza Node y vuelve a ejecutar este script."
}

$gh = Find-Programa -Nombre 'gh.exe'
$hayVariable = [bool]([Environment]::GetEnvironmentVariable('GH_TOKEN', 'User')) -or
    [bool]([Environment]::GetEnvironmentVariable('GITHUB_TOKEN', 'User'))
if ($null -eq $gh) {
    if (-not $hayVariable) {
        throw ('No encuentro gh.exe (GitHub CLI) y tampoco tienes definida la variable de entorno GH_TOKEN, así que la tarea no tendría con qué entrar en GitHub. ' +
            'Instala GitHub CLI (winget install --id GitHub.cli), abre una ventana nueva de PowerShell, inicia sesión con «gh auth login» y vuelve a ejecutar este script.')
    }
    Write-Warning 'No encuentro gh.exe (GitHub CLI): la tarea usará el token de la variable de entorno GH_TOKEN o GITHUB_TOKEN de tu usuario.'
}
else {
    # Solo se mira si hay sesión iniciada (código de salida); el token no se pide ni se muestra.
    $sesion = Start-Process -FilePath $gh -ArgumentList @('auth', 'status') -WindowStyle Hidden -Wait -PassThru
    if ($sesion.ExitCode -ne 0 -and -not $hayVariable) {
        Write-Warning 'GitHub CLI está instalado, pero «gh auth status» dice que la sesión no está bien (no has iniciado sesión, ha caducado o ahora mismo no hay conexión). Si hace falta, ejecuta «gh auth login»; hasta entonces la tarea no podrá sincronizar (lo verás en local\sync.log).'
    }
}

if (-not (Test-Path -LiteralPath $config -PathType Leaf)) {
    Write-Warning "Todavía no existe «${config}». La tarea se registra igual, pero no sincronizará nada hasta que crees ese archivo."
}

$conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
if (-not (Test-Path -LiteralPath $conhost -PathType Leaf)) {
    Write-Warning 'No encuentro conhost.exe: la tarea lanzará node directamente y verás parpadear una ventana cada vez que se ejecute.'
    $conhost = ''
}

$usuario = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

# ---------- registrar ----------

$comunes = @{
    Lanzador = $conhost
    Node     = $node
    Guion    = $guion
    Gh       = $gh
    Carpeta  = $carpetaProyecto
    Usuario  = $usuario
    Minutos  = $Minutos
}

$alIniciarSesion = $true
try {
    $definicion = New-DefinicionTarea @comunes -AlIniciarSesion $true
    Register-ScheduledTask -TaskName $NombreTarea -InputObject $definicion -Force | Out-Null
}
catch {
    # En algunos equipos el disparador «al iniciar sesión» exige ser administrador. Sin él la tarea
    # sigue ejecutándose cada pocos minutos mientras la sesión esté abierta, que es lo importante.
    Write-Warning "No se ha podido registrar con el disparador «al iniciar sesión» ($($_.Exception.Message.Trim())). Se registra solo con la repetición cada $Minutos minutos."
    $alIniciarSesion = $false
    $definicion = New-DefinicionTarea @comunes -AlIniciarSesion $false
    Register-ScheduledTask -TaskName $NombreTarea -InputObject $definicion -Force | Out-Null
}

$cuando = "cada $Minutos minutos"
if ($alIniciarSesion) { $cuando += ' y al iniciar sesión' }
if ($null -ne $existente) { $verbo = 'actualizada' } else { $verbo = 'registrada' }

Write-Host "Tarea «${NombreTarea}» ${verbo}: se ejecuta $cuando, sin ventanas."
Write-Host "  Node:      $node ($versionNode)"
if ($null -ne $gh) { Write-Host "  GitHub:    $gh" }
Write-Host "  Programa:  $guion"
Write-Host "  Registro:  $registro"
Write-Host ''
Write-Host 'Para probarla ahora mismo:  Start-ScheduledTask -TaskName PlanEstudioSync'
Write-Host 'Para ver cuándo se ejecutó: Get-ScheduledTaskInfo -TaskName PlanEstudioSync'
Write-Host 'Para quitarla:              vuelve a ejecutar este script con -Quitar'
