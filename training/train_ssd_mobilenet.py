import argparse
import importlib.util
import json
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path


MODEL_NAME = "ssd_mobilenet_v2_fpnlite_320x320_coco17_tpu-8"
MODEL_URL = (
    "https://download.tensorflow.org/models/object_detection/tf2/20200711/"
    f"{MODEL_NAME}.tar.gz"
)
CLASS_NAMES = [
    "billete_20", "billete_50", "billete_100", "billete_200", "billete_500", "billete_1000",
    "moneda_1", "moneda_2", "moneda_5", "moneda_10", "moneda_20",
]


def parse_args():
    parser = argparse.ArgumentParser(description="Fine-tunea SSD MobileNet V2 FPNLite con TensorFlow Object Detection API.")
    parser.add_argument("--data", type=Path, default=Path("training/data"), help="Carpeta creada por prepare_tfrecords.py.")
    parser.add_argument("--output", type=Path, default=Path("training/artifacts/ssd_mobilenet_v2_fpnlite_320"))
    parser.add_argument("--steps", type=int, default=10000)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--skip-training", action="store_true", help="Evalúa/exporta desde un checkpoint ya existente.")
    parser.add_argument("--skip-tfjs", action="store_true", help="Omite la conversión adicional a TensorFlow.js (model.json).")
    return parser.parse_args()


def require_training_inputs(data_dir):
    required = [
        data_dir / "train.tfrecord",
        data_dir / "validation.tfrecord",
        data_dir / "test.tfrecord",
        data_dir / "label_map.pbtxt",
        data_dir / "dataset_summary.json",
    ]
    missing = [path for path in required if not path.is_file()]
    if missing:
        raise FileNotFoundError(
            "Primero crea y valida los TFRecords con training/prepare_tfrecords.py. Faltan: "
            + ", ".join(str(path) for path in missing)
        )
    summary = json.loads((data_dir / "dataset_summary.json").read_text(encoding="utf-8"))
    if not summary.get("classes"):
        raise ValueError("El dataset no contiene clases etiquetadas.")
    if any(summary.get("splits", {}).get(split, 0) < 1 for split in ("train", "validation", "test")):
        raise ValueError("Se necesitan imágenes separadas para train, validación y prueba.")
    return summary


def find_object_detection_directory():
    spec = importlib.util.find_spec("object_detection")
    if not spec or not spec.origin:
        raise RuntimeError(
            "No se encontró TensorFlow Object Detection API. Ejecuta training/bootstrap_tfod.sh "
            "en WSL2/Linux/Colab y activa ese entorno."
        )
    return Path(spec.origin).resolve().parent


def download_model_zoo(output_dir):
    cache_dir = output_dir / "model_zoo" / MODEL_NAME
    config = cache_dir / "pipeline.config"
    checkpoint = cache_dir / "checkpoint" / "ckpt-0.index"
    if config.is_file() and checkpoint.is_file():
        return cache_dir

    cache_dir.parent.mkdir(parents=True, exist_ok=True)
    archive_path = cache_dir.parent / f"{MODEL_NAME}.tar.gz"
    print(f"Descargando checkpoint oficial de TensorFlow Model Zoo: {MODEL_NAME}")
    urllib.request.urlretrieve(MODEL_URL, archive_path)
    extraction_root = cache_dir.parent
    with tarfile.open(archive_path, "r:gz") as archive:
        root = extraction_root.resolve()
        for member in archive.getmembers():
            if member.issym() or member.islnk() or member.isdev():
                raise ValueError("El archivo de modelo contiene entradas no permitidas.")
            target = (extraction_root / member.name).resolve()
            if not target.is_relative_to(root):
                raise ValueError("El archivo de modelo contiene una ruta no válida.")
        archive.extractall(extraction_root)
    archive_path.unlink(missing_ok=True)
    if not config.is_file() or not checkpoint.is_file():
        raise FileNotFoundError("El archivo descargado no contiene el pipeline y checkpoint esperados.")
    return cache_dir


def configure_pipeline(base_config, output_config, data_dir, checkpoint, batch_size, steps, class_ids):
    from google.protobuf import text_format
    from object_detection.protos import pipeline_pb2

    pipeline = pipeline_pb2.TrainEvalPipelineConfig()
    text_format.Parse(base_config.read_text(encoding="utf-8"), pipeline)
    if not pipeline.HasField("model") or not pipeline.model.HasField("ssd"):
        raise ValueError("La configuración descargada no es SSD.")
    pipeline.model.ssd.num_classes = len(class_ids)
    pipeline.train_config.batch_size = batch_size
    pipeline.train_config.num_steps = steps
    pipeline.train_config.fine_tune_checkpoint = str(checkpoint)
    pipeline.train_config.fine_tune_checkpoint_type = "detection"

    pipeline.train_input_reader.label_map_path = str(data_dir / "label_map.pbtxt")
    pipeline.train_input_reader.tf_record_input_reader.input_path[:] = [str(data_dir / "train.tfrecord")]
    pipeline.train_input_reader.shuffle = True

    if not pipeline.eval_input_reader:
        raise ValueError("El pipeline SSD no declara un lector de evaluación.")
    pipeline.eval_input_reader[0].label_map_path = str(data_dir / "label_map.pbtxt")
    pipeline.eval_input_reader[0].tf_record_input_reader.input_path[:] = [str(data_dir / "validation.tfrecord")]
    pipeline.eval_input_reader[0].shuffle = False
    pipeline.eval_input_reader[0].num_epochs = 1
    pipeline.eval_input_reader[0].sample_1_of_n_examples = 1

    output_config.parent.mkdir(parents=True, exist_ok=True)
    output_config.write_text(text_format.MessageToString(pipeline), encoding="utf-8")


def run_object_detection_script(script, arguments):
    command = [sys.executable, str(script), *map(str, arguments), "--alsologtostderr"]
    print("Ejecutando:", " ".join(command))
    subprocess.run(command, check=True)


def run_evaluation(api_dir, config_path, checkpoint_dir, output_dir):
    output_dir.mkdir(parents=True, exist_ok=True)
    run_object_detection_script(
        api_dir / "model_main_tf2.py",
        [
            "--pipeline_config_path", config_path,
            "--model_dir", output_dir,
            "--checkpoint_dir", checkpoint_dir,
            "--eval_timeout", 600,
        ],
    )


def write_event_metrics(tf, event_dir, destination, split_name):
    metrics = {}
    for event_file in event_dir.rglob("events.out.tfevents.*"):
        for event in tf.compat.v1.train.summary_iterator(str(event_file)):
            for value in event.summary.value:
                if value.HasField("simple_value"):
                    metrics[value.tag] = float(value.simple_value)
    report = {"split": split_name, "metrics": metrics}
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if not metrics:
        print(f"Aviso: no se encontraron métricas escalares en {event_dir}.")
    else:
        print(f"Métricas {split_name} guardadas en {destination}.")


def json_safe(value):
    if isinstance(value, dict):
        return {key: json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(item) for item in value]
    if hasattr(value, "tolist"):
        return json_safe(value.tolist())
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def export_tflite(api_dir, config_path, checkpoint_dir, export_dir, class_ids):
    import tensorflow as tf

    export_dir.mkdir(parents=True, exist_ok=True)
    run_object_detection_script(
        api_dir / "export_tflite_graph_tf2.py",
        [
            "--pipeline_config_path", config_path,
            "--trained_checkpoint_dir", checkpoint_dir,
            "--output_directory", export_dir / "tflite_graph",
        ],
    )
    saved_model_dir = export_dir / "tflite_graph" / "saved_model"
    if not (saved_model_dir / "saved_model.pb").is_file():
        raise FileNotFoundError(f"No se encontró el SavedModel temporal en {saved_model_dir}.")

    converter = tf.lite.TFLiteConverter.from_saved_model(str(saved_model_dir))
    converter.optimizations = [tf.lite.Optimize.DEFAULT]
    model_bytes = converter.convert()
    model_path = export_dir / "currency_detector.tflite"
    model_path.write_bytes(model_bytes)

    labels = {str(index): name for name, index in class_ids.items()}
    (export_dir / "labels.json").write_text(json.dumps(labels, ensure_ascii=False, indent=2), encoding="utf-8")
    ordered_labels = [name for name, _ in sorted(class_ids.items(), key=lambda item: item[1])]
    (export_dir / "labels.txt").write_text("\n".join(ordered_labels) + "\n", encoding="utf-8")

    interpreter = tf.lite.Interpreter(model_path=str(model_path))
    interpreter.allocate_tensors()
    signature = interpreter.get_signature_list()
    details = json_safe({
        "architecture": MODEL_NAME,
        "classes": labels,
        "input_details": interpreter.get_input_details(),
        "output_details": interpreter.get_output_details(),
        "signatures": signature,
        "model_bytes": len(model_bytes),
        "quantization": "dynamic_range_weights",
    })
    (export_dir / "model_metadata.json").write_text(json.dumps(details, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Modelo TFLite listo: {model_path} ({len(model_bytes) / (1024 * 1024):.1f} MB)")


def export_tfjs(api_dir, config_path, checkpoint_dir, export_dir, class_ids):
    import shutil

    saved_model_root = export_dir / "web_saved_model"
    run_object_detection_script(
        api_dir / "exporter_main_v2.py",
        [
            "--input_type", "image_tensor",
            "--pipeline_config_path", config_path,
            "--trained_checkpoint_dir", checkpoint_dir,
            "--output_directory", saved_model_root,
        ],
    )
    saved_model_dir = saved_model_root / "saved_model"
    if not (saved_model_dir / "saved_model.pb").is_file():
        raise FileNotFoundError(f"No se encontró el SavedModel web en {saved_model_dir}.")

    web_model_dir = export_dir / "web_model"
    web_model_dir.mkdir(parents=True, exist_ok=True)
    converter_bin = shutil.which("tensorflowjs_converter")
    if not converter_bin:
        print(
            "Aviso: 'tensorflowjs_converter' no está instalado en este entorno. "
            "Se exportó el SavedModel web; conviértelo con:\n"
            f"  tensorflowjs_converter --input_format=tf_saved_model --output_format=tfjs_graph_model "
            f"\"{saved_model_dir}\" \"{web_model_dir}\""
        )
        return

    command = [
        converter_bin,
        "--input_format=tf_saved_model",
        "--output_format=tfjs_graph_model",
        "--signature_name=serving_default",
        "--saved_model_tags=serve",
        str(saved_model_dir),
        str(web_model_dir),
    ]
    print("Ejecutando:", " ".join(command))
    subprocess.run(command, check=True)

    labels = {str(index): name for name, index in class_ids.items()}
    (web_model_dir / "labels.json").write_text(json.dumps(labels, ensure_ascii=False, indent=2), encoding="utf-8")
    web_meta = {
        "architecture": MODEL_NAME,
        "format": "tfjs_graph_model",
        "input_type": "uint8_image_tensor",
        "classes": labels,
    }
    (web_model_dir / "model_metadata.json").write_text(json.dumps(web_meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Modelo TensorFlow.js listo en: {web_model_dir}")


def main():
    args = parse_args()
    if args.steps < 1 or args.batch_size < 1:
        raise ValueError("--steps y --batch-size deben ser mayores que cero.")
    dataset_summary = require_training_inputs(args.data)
    class_ids = dataset_summary["classes"]
    print(f"Dataset: {dataset_summary['images']} imágenes, {dataset_summary['objects']} cajas.")
    print(f"Entrenamiento inicial con {len(class_ids)} de {len(CLASS_NAMES)} denominaciones: {', '.join(class_ids)}.")
    for split in ("validation", "test"):
        split_classes = set(dataset_summary.get("split_classes", {}).get(split, []))
        missing_classes = set(class_ids) - split_classes
        if missing_classes:
            print(f"Aviso: {split} no evalúa: {', '.join(sorted(missing_classes))}.")

    try:
        import tensorflow as tf
    except ImportError as error:
        raise RuntimeError("TensorFlow no está instalado en este entorno.") from error

    api_dir = find_object_detection_directory()
    args.output.mkdir(parents=True, exist_ok=True)
    model_dir = args.output / "model"
    zoo_dir = download_model_zoo(args.output)
    checkpoint_prefix = zoo_dir / "checkpoint" / "ckpt-0"
    validation_config = args.output / "pipeline_validation.config"
    configure_pipeline(
        zoo_dir / "pipeline.config", validation_config, args.data,
        checkpoint_prefix, args.batch_size, args.steps, class_ids,
    )

    if not args.skip_training:
        run_object_detection_script(
            api_dir / "model_main_tf2.py",
            [
                "--pipeline_config_path", validation_config,
                "--model_dir", model_dir,
                "--num_train_steps", args.steps,
            ],
        )
    elif not (model_dir / "checkpoint").is_file():
        raise FileNotFoundError("--skip-training requiere checkpoints en el directorio model.")

    validation_dir = args.output / "evaluation_validation"
    run_evaluation(api_dir, validation_config, model_dir, validation_dir)
    write_event_metrics(tf, validation_dir, args.output / "validation_metrics.json", "validation")

    test_config = args.output / "pipeline_test.config"
    from google.protobuf import text_format
    from object_detection.protos import pipeline_pb2
    test_pipeline = pipeline_pb2.TrainEvalPipelineConfig()
    text_format.Parse(validation_config.read_text(encoding="utf-8"), test_pipeline)
    test_pipeline.eval_input_reader[0].tf_record_input_reader.input_path[:] = [str(args.data / "test.tfrecord")]
    test_config.write_text(text_format.MessageToString(test_pipeline), encoding="utf-8")

    test_dir = args.output / "evaluation_test"
    run_evaluation(api_dir, test_config, model_dir, test_dir)
    write_event_metrics(tf, test_dir, args.output / "test_metrics.json", "test")

    export_tflite(api_dir, validation_config, model_dir, args.output / "export", class_ids)
    if not args.skip_tfjs:
        export_tfjs(api_dir, validation_config, model_dir, args.output / "export", class_ids)
    (args.output / "dataset_summary.json").write_text(
        json.dumps(dataset_summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"Error: {error}", file=sys.stderr)
        raise SystemExit(2)
