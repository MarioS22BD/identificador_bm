param(
    [string]$PythonVersion = "3.13",
    [string]$OrtVersion = "1.21.0"
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$VenvPython = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
$VendorDir = Join-Path $ProjectRoot "vendor"

if (-not (Get-Command py -ErrorAction SilentlyContinue)) {
    throw "No se encontró el lanzador 'py'. Instala Python $PythonVersion desde python.org y vuelve a intentarlo."
}

if (-not (Test-Path $VenvPython)) {
    & py "-$PythonVersion" -m venv (Join-Path $PSScriptRoot ".venv")
    if ($LASTEXITCODE -ne 0) {
        throw "No se pudo crear el entorno virtual con Python $PythonVersion."
    }
}

& $VenvPython -c "import sys; print('Python', sys.version); assert sys.version_info >= (3, 10) and sys.version_info < (3, 14), 'Usa Python 3.10 a 3.13'"
if ($LASTEXITCODE -ne 0) {
    throw "El entorno requiere Python 3.10 a 3.13."
}

& $VenvPython -m pip install --upgrade pip
if ($LASTEXITCODE -ne 0) {
    throw "No se pudo actualizar pip."
}

& $VenvPython -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE -ne 0) {
    throw "No se pudieron instalar PyTorch y torchvision para CPU."
}

& $VenvPython -m pip install -r (Join-Path $PSScriptRoot "requirements-windows.txt")
if ($LASTEXITCODE -ne 0) {
    throw "No se pudieron instalar los paquetes de entrenamiento."
}

New-Item -ItemType Directory -Force -Path $VendorDir | Out-Null
$OrtBaseUrl = "https://cdn.jsdelivr.net/npm/onnxruntime-web@$OrtVersion/dist"
foreach ($Asset in @(
    "ort.min.js",
    "ort-wasm-simd-threaded.mjs",
    "ort-wasm-simd-threaded.wasm",
    "ort-wasm-simd-threaded.jsep.mjs",
    "ort-wasm-simd-threaded.jsep.wasm"
)) {
    Invoke-WebRequest "$OrtBaseUrl/$Asset" -OutFile (Join-Path $VendorDir $Asset)
}

Write-Host ""
Write-Host "Entorno listo. Para validar el dataset:"
Write-Host "& `"$VenvPython`" training/train_yolo_windows.py --validate-only"
Write-Host "Para entrenar:"
Write-Host "& `"$VenvPython`" training/train_yolo_windows.py"
