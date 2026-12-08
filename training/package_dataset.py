import argparse
import csv
import io
import zipfile
from pathlib import Path

from prepare_tfrecords import read_records, summarize_quality_warnings, validate_coverage


def parse_args():
    parser = argparse.ArgumentParser(
        description="Valida el CSV y empaqueta CSV + imágenes en un ZIP listo para Google Colab."
    )
    parser.add_argument("--annotations", type=Path, required=True, help="Ruta al archivo etiquetas-dataset-mxn.csv.")
    parser.add_argument("--images", type=Path, required=True, help="Carpeta con las imágenes del dataset.")
    parser.add_argument("--output", type=Path, default=Path("training/dataset_bundle.zip"), help="Archivo ZIP de salida.")
    return parser.parse_args()


def build_bundle(annotations_path: Path, images_dir: Path, output_zip: Path) -> None:
    records, class_ids = read_records(annotations_path, images_dir)
    coverage = validate_coverage(records)
    warnings = summarize_quality_warnings(records, coverage)

    output_zip.parent.mkdir(parents=True, exist_ok=True)
    csv_buffer = io.StringIO()
    fieldnames = [
        "archivo", "archivo_original", "objeto", "clase", "tipo", "valor_mxn",
        "cara", "bbox_x", "bbox_y", "bbox_width", "bbox_height",
    ]
    writer = csv.DictWriter(csv_buffer, fieldnames=fieldnames)
    writer.writeheader()

    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_DEFLATED) as bundle:
        for record in records:
            normalized_name = Path(record["file_name"]).with_suffix(".jpg").name
            bundle.writestr(f"images/{normalized_name}", record["encoded"])
            for index, ann in enumerate(record["annotations"], start=1):
                x, y, w, h = ann["bbox"]
                writer.writerow({
                    "archivo": normalized_name,
                    "archivo_original": record["path"].name,
                    "objeto": index,
                    "clase": ann["class_name"],
                    "tipo": ann["type"],
                    "valor_mxn": ann["value"],
                    "cara": ann["side"],
                    "bbox_x": f"{x:.8f}",
                    "bbox_y": f"{y:.8f}",
                    "bbox_width": f"{w:.8f}",
                    "bbox_height": f"{h:.8f}",
                })

        bundle.writestr("etiquetas-dataset-mxn.csv", csv_buffer.getvalue().encode("utf-8-sig"))

    print(f"Paquete listo: {output_zip} ({len(records)} imágenes, {len(class_ids)} clases).")
    for warning in warnings:
        print(f"Aviso: {warning}")


def main():
    args = parse_args()
    build_bundle(args.annotations, args.images, args.output)


if __name__ == "__main__":
    main()
