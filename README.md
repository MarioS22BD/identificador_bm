# Asistente Financiero Visual

Aplicación web progresiva (PWA) para el proyecto de reconocimiento en tiempo real de billetes y monedas mexicanos descrito en el PDF del curso. Incluye captura de cámara local, inferencia en navegador mediante TensorFlow.js (`models/currency_detector/`), estimación de distancia calibrada por denominación Banxico, control de repetición con suavizado temporal, modo individual o suma total, alertas auditivas/hápticas y herramienta integrada de recolección y etiquetado de dataset.

## Estado actual

- **Aplicación PWA (`asistente-financiero.html`, `Js/detector.js`, `Js/finance.js`, `Js/dataset.js`)**: carga el detector ONNX desde `models/currency_detector/currency_detector.onnx` y las clases desde `labels.json`. Si no hay un modelo disponible, la cámara funciona en vista previa sin simular predicciones.
- **Dataset local (`billetes y monedas/etiquetas-dataset-mxn.csv`)**: contiene 236 imágenes, 240 cajas y las 11 denominaciones del proyecto. `billete_1000` y `moneda_20` tienen menos de 10 imágenes cada una, por lo que necesitan más muestras para evaluaciones fiables.
- **Entrenamiento**: disponible en Windows con YOLOv8n para CPU mediante `training/train_yolo_windows.py`; también se conserva el flujo alternativo de **Google Colab (GPU)** en `training/entrenar_colab.ipynb` y SSD MobileNet.

## Ejecución local

Desde esta carpeta, inicia un servidor local:

```powershell
powershell -ExecutionPolicy Bypass -File training\prepare_windows.ps1
$python = ".\training\.venv\Scripts\python.exe"
& $python training\train_yolo_windows.py --validate-only
& $python training\train_yolo_windows.py --epochs 100 --imgsz 320 --batch 2
```

El primer comando prepara un entorno virtual, instala PyTorch para CPU y descarga ONNX Runtime Web a `vendor/`. El entrenamiento transforma el CSV existente, reserva particiones separadas de entrenamiento/validación/prueba, calcula métricas y exporta el modelo directamente a `models/currency_detector/`. Los resultados y `best.pt` quedan en `training/artifacts/yolo_mxn/`.

El entrenamiento inicial puede tardar en CPU. Con pocas imágenes, las métricas no son una medida fiable de uso real; revisa los avisos de cobertura y los resultados de validación y prueba antes de usarlo con personas.

### Ejecutar la PWA

```powershell
python training\serve_windows.py
```

Abre `http://127.0.0.1:8000/`. Cámara y service worker requieren `localhost` o HTTPS. El servidor define los MIME types necesarios para los módulos `.mjs` y el runtime WebAssembly. Tras cargar los archivos locales por primera vez con conexión, el service worker los guarda en caché para uso sin conexión.

## Construir y empaquetar el dataset

Abre el acordeón **Herramienta de dataset local (entrenamiento)** en la app y pulsa **Ingresar imágenes**. Cada objeto se etiqueta con su denominación, cara (`anverso`/`reverso`) y bounding box normalizado `[x, y, ancho, alto]`. La galería muestra el avance de cobertura sobre las 11 clases del proyecto y exporta `etiquetas-dataset-mxn.csv`.

Para validar y empaquetar el dataset para Google Colab desde Windows:

```powershell
python training/prepare_tfrecords.py --annotations "C:\Users\DELL\Downloads\etiquetas-dataset-mxn.csv" --images "C:\Users\DELL\Downloads" --validate-only
python training/package_dataset.py --annotations "C:\Users\DELL\Downloads\etiquetas-dataset-mxn.csv" --images "C:\Users\DELL\Downloads"
```

Si capturas ráfagas de fotos muy parecidas, puedes agregar una columna opcional `grupo` en el CSV para que `prepare_tfrecords.py` mantenga todo el grupo en una misma partición (`train`, `validation` o `test`) y evite fuga de datos.

## Entrenamiento SSD MobileNet V2 FPNLite (Google Colab o WSL2)

- **Opción recomendada (Google Colab)**: abre `training/entrenar_colab.ipynb` en Colab con GPU T4, sube `training/dataset_bundle.zip`, `training/prepare_tfrecords.py` y `training/train_ssd_mobilenet.py`, ejecuta todas las celdas y descarga `resultados_modelo_mxn.zip` (incluye `web_model/` para la PWA, `currency_detector.tflite` y métricas JSON).
- **Opción WSL2/Linux** (Python 3.10/3.11 + TensorFlow 2.15):

```bash
python3.11 -m venv .venv
source .venv/bin/activate
sudo apt-get update && sudo apt-get install -y protobuf-compiler git
bash training/bootstrap_tfod.sh
python training/prepare_tfrecords.py \
  --annotations "/mnt/c/Users/DELL/Downloads/etiquetas-dataset-mxn.csv" \
  --images "/mnt/c/Users/DELL/Downloads" \
  --output training/data
python training/train_ssd_mobilenet.py \
  --data training/data \
  --output training/artifacts/ssd_mobilenet_v2_fpnlite_320
```

## Contrato de detección, distancia y control de repetición

`Js/detector.js` publica detecciones en `window.publishCurrencyDetections(detections, { inferenceMs })` con formato:

```js
{
  className: "billete_20",
  score: 0.91,
  bbox: [0.12, 0.18, 0.46, 0.31]
}
```

- **Clases aceptadas**: `billete_20`, `billete_50`, `billete_100`, `billete_200`, `billete_500`, `billete_1000`, `moneda_1`, `moneda_2`, `moneda_5`, `moneda_10`, `moneda_20`.
- **Suavizado y anti-repetición**: en tiempo real exige 2 fotogramas consistentes, aplica un margen de 850 ms ante parpadeos y un enfriamiento de 4 s antes de repetir el mismo anuncio.
- **Estimación de distancia**: calcula la distancia aproximada en cm usando dimensiones físicas oficiales de Banxico (diagonal para billetes, diámetro para monedas) y permite calibración a 25 cm desde la app (`localStorage`).

## Pendientes del proyecto

1. Completar el dataset propio con las **11 denominaciones** (anverso y reverso) bajo condiciones variadas de luz, fondos, dobleces y desgaste.
2. Entrenar el modelo en Colab, verificar métricas (`validation_metrics.json`, `test_metrics.json`) y copiar `web_model/` en `models/currency_detector/` + `vendor/tf.min.js`.
3. Realizar pruebas con usuarios voluntarios (antifaz o discapacidad visual) en un entorno seguro, medir velocidad/distancia/iluminación y ajustar umbrales.
4. Limpiar/commitear el repositorio Git, desplegar la PWA en HTTPS público, redactar el documento técnico PDF y grabar el video demostrativo (máx. 5 min).
