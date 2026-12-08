import argparse
import csv
import io
import json
import random
import sys
from collections import Counter, defaultdict
from pathlib import Path

from PIL import Image, ImageOps


CLASS_NAMES = [
    "billete_20", "billete_50", "billete_100", "billete_200", "billete_500", "billete_1000",
    "moneda_1", "moneda_2", "moneda_5", "moneda_10", "moneda_20",
]
REQUIRED_COLUMNS = {
    "archivo", "clase", "tipo", "valor_mxn", "cara",
    "bbox_x", "bbox_y", "bbox_width", "bbox_height",
}
SPLIT_RATIOS = {"train": 0.70, "validation": 0.15, "test": 0.15}


def parse_args():
    parser = argparse.ArgumentParser(description="Valida el CSV multiobjeto y crea TFRecords de detección.")
    parser.add_argument("--annotations", type=Path, required=True, help="CSV exportado desde la galería.")
    parser.add_argument("--images", type=Path, required=True, help="Carpeta con las fotos descargadas.")
    parser.add_argument("--output", type=Path, default=Path("training/data"))
    parser.add_argument("--validate-only", action="store_true", help="Valida CSV e imágenes sin crear TFRecords.")
    parser.add_argument("--seed", type=int, default=42)
    return parser.parse_args()


def read_records(annotation_path, images_dir):
    grouped = {}
    with annotation_path.open("r", encoding="utf-8-sig", newline="") as manifest:
        reader = csv.DictReader(manifest)
        missing = REQUIRED_COLUMNS - set(reader.fieldnames or [])
        if missing:
            raise ValueError(f"El CSV no contiene: {', '.join(sorted(missing))}")

        for row_number, row in enumerate(reader, start=2):
            file_name = row["archivo"].strip()
            if not file_name or Path(file_name).name != file_name:
                raise ValueError(f"Fila {row_number}: nombre de imagen no válido.")
            image_path = images_dir / file_name
            if not image_path.is_file():
                original_name = row.get("archivo_original", "").strip()
                if original_name and Path(original_name).name == original_name:
                    image_path = images_dir / original_name
                if not image_path.is_file():
                    raise ValueError(f"Fila {row_number}: falta {file_name} y su archivo original.")

            class_name = row["clase"].strip()
            if class_name not in CLASS_NAMES:
                raise ValueError(f"Fila {row_number}: clase desconocida '{class_name}'.")
            expected_type, raw_value = class_name.split("_")
            side = row["cara"].strip()
            if side not in {"anverso", "reverso"}:
                raise ValueError(f"Fila {row_number}: cara no válida '{side}'.")
            if row["tipo"].strip() != expected_type or int(row["valor_mxn"]) != int(raw_value):
                raise ValueError(f"Fila {row_number}: clase, tipo y valor no coinciden.")

            try:
                x, y, width, height = (float(row[key]) for key in (
                    "bbox_x", "bbox_y", "bbox_width", "bbox_height"
                ))
            except (TypeError, ValueError) as error:
                raise ValueError(f"Fila {row_number}: caja delimitadora no numérica.") from error
            if not all(map(lambda value: value == value and abs(value) != float("inf"), (x, y, width, height))):
                raise ValueError(f"Fila {row_number}: caja delimitadora no finita.")
            if x < 0 or y < 0 or width <= 0 or height <= 0 or x + width > 1.001 or y + height > 1.001:
                raise ValueError(f"Fila {row_number}: la caja debe ser positiva y quedar dentro de la imagen.")

            if file_name not in grouped:
                try:
                    with Image.open(image_path) as source:
                        image = ImageOps.exif_transpose(source).convert("RGB")
                        width_px, height_px = image.size
                        encoded = io.BytesIO()
                        image.save(encoded, format="JPEG", quality=95)
                except Exception as error:
                    raise ValueError(f"Fila {row_number}: no se pudo abrir {file_name}.") from error
                grouped[file_name] = {
                    "file_name": file_name,
                    "path": image_path,
                    "width": width_px,
                    "height": height_px,
                    "encoded": encoded.getvalue(),
                    "annotations": [],
                }

            grouped[file_name]["annotations"].append({
                "class_name": class_name,
                "type": expected_type,
                "value": int(raw_value),
                "side": side,
                "bbox": (x, y, width, height),
            })
            group_value = (row.get("grupo") or row.get("archivo_original") or "").strip()
            if group_value:
                grouped[file_name]["group"] = group_value

    records = list(grouped.values())
    if not records:
        raise ValueError("El CSV no contiene anotaciones.")
    present_classes = [
        class_name for class_name in CLASS_NAMES
        if any(annotation["class_name"] == class_name for record in records for annotation in record["annotations"])
    ]
    class_ids = {name: index + 1 for index, name in enumerate(present_classes)}
    for record in records:
        for annotation in record["annotations"]:
            annotation["class_id"] = class_ids[annotation["class_name"]]
    return records, class_ids


def validate_coverage(records):
    class_images = defaultdict(set)
    class_sides = defaultdict(set)
    present_classes = {annotation["class_name"] for record in records for annotation in record["annotations"]}
    for record in records:
        for annotation in record["annotations"]:
            class_images[annotation["class_name"]].add(record["file_name"])
            class_sides[annotation["class_name"]].add(annotation["side"])

    problems = []
    for class_name in (name for name in CLASS_NAMES if name in present_classes):
        image_count = len(class_images[class_name])
        missing_sides = {"anverso", "reverso"} - class_sides[class_name]
        if missing_sides:
            problems.append(f"{class_name}: faltan {', '.join(sorted(missing_sides))}")

    if problems:
        raise ValueError(
            "Hay clases sin las dos caras requeridas; no se generaron TFRecords:\n"
            + "\n".join(f"- {problem}" for problem in problems)
            + "\nAgrega el lado que falta para cada clase presente."
        )

    return {
        class_name: {
            "images": len(class_images[class_name]),
            "annotations": sum(
                1 for record in records for annotation in record["annotations"]
                if annotation["class_name"] == class_name
            ),
            "sides": sorted(class_sides[class_name]),
        }
        for class_name in CLASS_NAMES if class_name in present_classes
    }


def assign_splits(records, seed):
    classes_per_image = {
        record["file_name"]: {annotation["class_name"] for annotation in record["annotations"]}
        for record in records
    }
    group_per_image = {
        record["file_name"]: record.get("group") or record["file_name"]
        for record in records
    }
    group_to_images = defaultdict(list)
    for record in records:
        group_to_images[group_per_image[record["file_name"]]].append(record["file_name"])

    image_names = [record["file_name"] for record in records]
    present_classes = [class_name for class_name in CLASS_NAMES if any(
        class_name in classes for classes in classes_per_image.values()
    )]
    if len(group_to_images) < len(present_classes) + 2 and len(image_names) < len(present_classes) + 2:
        raise ValueError(
            "No hay fotos distintas suficientes para mantener una imagen de entrenamiento por clase "
            "y reservar imágenes separadas para validación y prueba."
        )

    rng = random.Random(seed)
    assigned = {name: set() for name in SPLIT_RATIOS}
    remaining_groups = set(group_to_images)
    covered = set()

    def group_classes(group_id):
        return set().union(*(classes_per_image[name] for name in group_to_images[group_id]))

    while covered != set(present_classes):
        candidates = [gid for gid in sorted(remaining_groups) if group_classes(gid) - covered]
        if not candidates:
            raise ValueError("No se pudo conservar una muestra de entrenamiento por cada clase.")
        rng.shuffle(candidates)
        candidate = max(candidates, key=lambda gid: len(group_classes(gid) - covered))
        assigned["train"].update(group_to_images[candidate])
        remaining_groups.remove(candidate)
        covered.update(group_classes(candidate))

    train_target = max(len(assigned["train"]), round(len(image_names) * SPLIT_RATIOS["train"]))
    validation_target = max(1, round(len(image_names) * SPLIT_RATIOS["validation"]))
    remaining_group_list = sorted(remaining_groups)
    rng.shuffle(remaining_group_list)

    while len(assigned["train"]) < train_target and len(remaining_group_list) > 2:
        assigned["train"].update(group_to_images[remaining_group_list.pop()])
    if len(remaining_group_list) < 2:
        raise ValueError("Faltan fotos o grupos distintos para separar validación y prueba sin reutilizar imágenes.")
    while len(assigned["validation"]) < validation_target and len(remaining_group_list) > 1:
        assigned["validation"].update(group_to_images[remaining_group_list.pop()])
    for gid in remaining_group_list:
        assigned["test"].update(group_to_images[gid])
    return assigned


def summarize_quality_warnings(records, coverage):
    warnings = []
    missing_classes = [name for name in CLASS_NAMES if name not in coverage]
    if missing_classes:
        warnings.append(f"Faltan {len(missing_classes)} denominaciones del alcance: {', '.join(missing_classes)}.")
    low_count = [name for name, info in coverage.items() if info["images"] < 10]
    if low_count:
        warnings.append(
            f"Clases con pocas muestras (<10 fotos): {', '.join(low_count)}. "
            "Para robustez real se recomienda ampliar con distintos fondos, luz y desgaste."
        )
    all_boxes = [ann["bbox"] for record in records for ann in record["annotations"]]
    full_frame = sum(1 for _, _, w, h in all_boxes if w * h >= 0.88)
    if all_boxes and full_frame / len(all_boxes) >= 0.7:
        warnings.append(
            f"{full_frame} de {len(all_boxes)} cajas ocupan >=88% del encuadre. "
            "Agrega fotos con más fondo alrededor, distintos ángulos y billetes doblados u ocluidos."
        )
    return warnings


def bytes_feature(tf, values):
    return tf.train.Feature(bytes_list=tf.train.BytesList(value=values))


def int64_feature(tf, values):
    return tf.train.Feature(int64_list=tf.train.Int64List(value=values))


def float_feature(tf, values):
    return tf.train.Feature(float_list=tf.train.FloatList(value=values))


def make_example(tf, record):
    annotations = record["annotations"]
    xmins, ymins, xmaxs, ymaxs = [], [], [], []
    for annotation in annotations:
        x, y, width, height = annotation["bbox"]
        xmins.append(x)
        ymins.append(y)
        xmaxs.append(x + width)
        ymaxs.append(y + height)

    features = {
        "image/height": int64_feature(tf, [record["height"]]),
        "image/width": int64_feature(tf, [record["width"]]),
        "image/filename": bytes_feature(tf, [record["file_name"].encode("utf-8")]),
        "image/source_id": bytes_feature(tf, [record["file_name"].encode("utf-8")]),
        "image/encoded": bytes_feature(tf, [record["encoded"]]),
        "image/format": bytes_feature(tf, [b"jpeg"]),
        "image/object/bbox/xmin": float_feature(tf, xmins),
        "image/object/bbox/xmax": float_feature(tf, xmaxs),
        "image/object/bbox/ymin": float_feature(tf, ymins),
        "image/object/bbox/ymax": float_feature(tf, ymaxs),
        "image/object/class/text": bytes_feature(tf, [item["class_name"].encode("utf-8") for item in annotations]),
        "image/object/class/label": int64_feature(tf, [item["class_id"] for item in annotations]),
        "image/object/is_crowd": int64_feature(tf, [0] * len(annotations)),
        "image/object/difficult": int64_feature(tf, [0] * len(annotations)),
        "image/object/weight": float_feature(tf, [1.0] * len(annotations)),
    }
    return tf.train.Example(features=tf.train.Features(feature=features))


def write_outputs(records, split_files, output_dir, coverage, class_ids):
    try:
        import tensorflow as tf
    except ImportError as error:
        raise RuntimeError(
            "TFRecord export requires TensorFlow. Use the documented WSL2/Linux environment or Google Colab."
        ) from error

    output_dir.mkdir(parents=True, exist_ok=True)
    records_by_name = {record["file_name"]: record for record in records}
    for split, file_names in split_files.items():
        target = output_dir / f"{split}.tfrecord"
        with tf.io.TFRecordWriter(str(target)) as writer:
            for file_name in sorted(file_names):
                writer.write(make_example(tf, records_by_name[file_name]).SerializeToString())
        print(f"{split}: {len(file_names)} imágenes -> {target}")

    label_map = "\n".join(
        f"item {{\n  id: {index}\n  name: '{name}'\n}}"
        for name, index in class_ids.items()
    ) + "\n"
    (output_dir / "label_map.pbtxt").write_text(label_map, encoding="utf-8")
    summary = {
        "images": len(records),
        "objects": sum(len(record["annotations"]) for record in records),
        "splits": {split: len(names) for split, names in split_files.items()},
        "class_coverage": coverage,
        "classes": class_ids,
        "split_classes": {
            split: sorted({
                annotation["class_name"]
                for record in records if record["file_name"] in file_names
                for annotation in record["annotations"]
            })
            for split, file_names in split_files.items()
        },
    }
    (output_dir / "dataset_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def main():
    args = parse_args()
    records, class_ids = read_records(args.annotations, args.images)
    coverage = validate_coverage(records)
    split_files = assign_splits(records, args.seed)
    print(f"Validación completa: {len(records)} fotos, {sum(len(record['annotations']) for record in records)} objetos.")
    for class_name, details in coverage.items():
        print(f"  {class_name}: {details['images']} fotos, {details['annotations']} cajas")
    print(f"Clases incluidas: {len(class_ids)} de {len(CLASS_NAMES)} del proyecto.")
    print(f"Particiones: { {split: len(names) for split, names in split_files.items()} }")
    for warning in summarize_quality_warnings(records, coverage):
        print(f"Aviso: {warning}")
    if args.validate_only:
        return
    write_outputs(records, split_files, args.output, coverage, class_ids)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, csv.Error) as error:
        print(f"Error: {error}", file=sys.stderr)
        raise SystemExit(2)
