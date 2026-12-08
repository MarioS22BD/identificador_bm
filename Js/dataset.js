const DATASET_NAME = "cuenta-clara-dataset";
const DATASET_VERSION = 2;
const IMAGE_STORE = "images";
const MAX_IMAGE_SIZE = 20 * 1024 * 1024;

const datasetButton = document.getElementById("dataset-add");
const fileInput = document.getElementById("dataset-files");
const importButton = document.getElementById("dataset-import");
const importFilesInput = document.getElementById("dataset-import-files");
const photoButton = document.getElementById("dataset-photo");
const cameraVideo = document.getElementById("camera");
const uploadDialog = document.getElementById("upload-dialog");
const uploadClose = document.getElementById("upload-close");
const uploadCancel = document.getElementById("upload-cancel");
const uploadStatus = document.getElementById("upload-status");
const uploadQueue = document.getElementById("image-queue");
const queueCount = document.getElementById("queue-count");
const annotationCanvas = document.getElementById("annotation-canvas");
const annotationEmpty = document.getElementById("annotation-empty");
const annotationPosition = document.getElementById("annotation-position");
const annotationStatus = document.getElementById("annotation-status");
const annotationClear = document.getElementById("annotation-clear");
const annotationUndo = document.getElementById("annotation-undo");
const annotationPrevious = document.getElementById("annotation-prev");
const annotationNext = document.getElementById("annotation-next");
const denominationSelect = document.getElementById("dataset-denomination");
const sideSelect = document.getElementById("dataset-side");
const saveButton = document.getElementById("save-images");
const datasetCount = document.getElementById("dataset-count");
const datasetCountLabel = document.getElementById("dataset-count-label");
const datasetBreakdown = document.getElementById("dataset-breakdown");
const datasetMessage = document.getElementById("dataset-message");
const libraryButton = document.getElementById("dataset-open");
const libraryDialog = document.getElementById("library-dialog");
const libraryClose = document.getElementById("library-close");
const libraryCount = document.getElementById("library-count");
const libraryEmpty = document.getElementById("library-empty");
const gallery = document.getElementById("dataset-gallery");
const libraryStatus = document.getElementById("library-status");
const libraryCoverage = document.getElementById("library-coverage");
const exportButton = document.getElementById("export-manifest");

const ALL_PROJECT_CLASSES = [
    "billete_20", "billete_50", "billete_100", "billete_200", "billete_500", "billete_1000",
    "moneda_1", "moneda_2", "moneda_5", "moneda_10", "moneda_20"
];

let database;
let queuedImages = [];
let galleryUrls = [];
let currentImageIndex = 0;
let annotationImage = null;
let drawingStart = null;
let drawingCurrent = null;
let drawingLabel = null;

function openDatasetDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DATASET_NAME, DATASET_VERSION);
        request.onupgradeneeded = event => {
            const db = request.result;
            let store;
            if (!db.objectStoreNames.contains(IMAGE_STORE)) {
                store = db.createObjectStore(IMAGE_STORE, { keyPath: "id", autoIncrement: true });
                store.createIndex("className", "className", { unique: false });
                store.createIndex("side", "side", { unique: false });
            } else {
                store = request.transaction.objectStore(IMAGE_STORE);
            }
            if (event.oldVersion < 2) {
                const cursorRequest = store.openCursor();
                cursorRequest.onsuccess = () => {
                    const cursor = cursorRequest.result;
                    if (!cursor) return;
                    const image = cursor.value;
                    if (!Array.isArray(image.annotations)) {
                        image.annotations = image.bbox ? [{
                            className: image.className,
                            type: image.type,
                            value: image.value,
                            side: image.side,
                            bbox: image.bbox
                        }] : [];
                        delete image.bbox;
                        cursor.update(image);
                    }
                    cursor.continue();
                };
            }
        };
        request.onsuccess = () => {
            database = request.result;
            database.onversionchange = () => database.close();
            resolve(database);
        };
        request.onerror = () => reject(request.error || new Error("No se pudo abrir la base local."));
    });
}

function getAllImages() {
    return new Promise((resolve, reject) => {
        const request = database.transaction(IMAGE_STORE, "readonly").objectStore(IMAGE_STORE).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("No se pudo leer la base de imágenes."));
    });
}

function getAnnotations(image) {
    if (Array.isArray(image.annotations)) return image.annotations;
    return image.bbox ? [{
        className: image.className,
        type: image.type,
        value: image.value,
        side: image.side,
        bbox: image.bbox
    }] : [];
}

function updateSaveButton() {
    const allAnnotated = queuedImages.length > 0 && queuedImages.every(item => item.annotations.length > 0);
    saveButton.disabled = !database || !allAnnotated;
    saveButton.textContent = queuedImages.length > 0
        ? `Guardar ${queuedImages.length} ${queuedImages.length === 1 ? "imagen" : "imágenes"}`
        : "Guardar imágenes";
}

function renderQueue() {
    uploadQueue.replaceChildren();
    queuedImages.forEach((item, index) => {
        const figure = document.createElement("figure");
        figure.className = "queue-item";
        const select = document.createElement("button");
        select.className = "queue-select";
        select.type = "button";
        select.setAttribute("aria-label", `Anotar ${item.file.name}, ${item.annotations.length} cajas`);
        const image = document.createElement("img");
        image.src = item.previewUrl;
        image.alt = `Vista previa: ${item.file.name}`;
        const caption = document.createElement("figcaption");
        caption.textContent = item.file.name;
        select.append(image, caption);
        select.addEventListener("click", () => {
            currentImageIndex = index;
            renderQueue();
        });
        const remove = document.createElement("button");
        remove.className = "remove-queued";
        remove.type = "button";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Quitar ${item.file.name} de la selección`);
        remove.addEventListener("click", () => {
            URL.revokeObjectURL(item.previewUrl);
            queuedImages.splice(index, 1);
            if (index < currentImageIndex) currentImageIndex -= 1;
            else if (currentImageIndex >= queuedImages.length) currentImageIndex = Math.max(0, queuedImages.length - 1);
            renderQueue();
        });
        figure.append(select, remove);
        uploadQueue.append(figure);
    });
    const boxCount = queuedImages.reduce((total, item) => total + item.annotations.length, 0);
    queueCount.textContent = queuedImages.length
        ? `${currentImageIndex + 1} de ${queuedImages.length} imágenes · ${boxCount} ${boxCount === 1 ? "caja" : "cajas"}`
        : "No hay imágenes seleccionadas.";
    [...uploadQueue.querySelectorAll(".queue-select")].forEach((button, index) => {
        button.classList.toggle("is-active", index === currentImageIndex);
        button.classList.toggle("is-annotated", queuedImages[index].annotations.length > 0);
    });
    annotationPrevious.disabled = currentImageIndex <= 0 || queuedImages.length === 0;
    annotationNext.disabled = currentImageIndex >= queuedImages.length - 1;
    const activeAnnotations = queuedImages[currentImageIndex]?.annotations || [];
    annotationUndo.disabled = activeAnnotations.length === 0;
    annotationClear.disabled = activeAnnotations.length === 0;
    renderAnnotation();
    updateAnnotationStatus();
    updateSaveButton();
}

function clearQueue() {
    queuedImages.forEach(item => URL.revokeObjectURL(item.previewUrl));
    queuedImages = [];
    currentImageIndex = 0;
    annotationImage = null;
    drawingLabel = null;
    uploadQueue.replaceChildren();
    queueCount.textContent = "No hay imágenes seleccionadas.";
    annotationCanvas.classList.remove("is-ready");
    annotationCanvas.getContext("2d").clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
    annotationEmpty.hidden = false;
    annotationPosition.textContent = "Selecciona imágenes para comenzar.";
    annotationStatus.textContent = "Selecciona etiqueta y cara, y dibuja cada objeto.";
    fileInput.value = "";
    updateSaveButton();
}

function renderAnnotation() {
    const item = queuedImages[currentImageIndex];
    if (!item) {
        annotationImage = null;
        annotationCanvas.classList.remove("is-ready");
        annotationEmpty.hidden = false;
        annotationCanvas.getContext("2d").clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
        return;
    }

    const selectedIndex = currentImageIndex;
    const image = new Image();
    image.onload = () => {
        if (selectedIndex !== currentImageIndex) return;
        const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
        annotationCanvas.width = Math.round(image.naturalWidth * scale);
        annotationCanvas.height = Math.round(image.naturalHeight * scale);
        annotationImage = image;
        annotationCanvas.classList.add("is-ready");
        annotationEmpty.hidden = true;
        drawAnnotation();
    };
    image.onerror = () => {
        annotationCanvas.classList.remove("is-ready");
        annotationEmpty.hidden = false;
        annotationEmpty.textContent = "No se pudo mostrar esta imagen. Elimina el archivo e intenta con otra foto.";
    };
    image.src = item.previewUrl;
}

function drawAnnotation(previewBox = null) {
    if (!annotationImage) return;
    const context = annotationCanvas.getContext("2d");
    context.clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
    context.drawImage(annotationImage, 0, 0, annotationCanvas.width, annotationCanvas.height);

    const item = queuedImages[currentImageIndex];
    getAnnotations(item).forEach((annotation, index) => {
        const color = `hsl(${(index * 67 + 145) % 360} 70% 38%)`;
        drawBox(context, annotation.bbox, color, `${getClassLabel(annotation)} · ${annotation.side}`);
    });
    if (previewBox) drawBox(context, previewBox, "#e29a32", drawingLabel ? getClassLabel(drawingLabel) : "");
}

function drawBox(context, box, color, label) {
    const x = box[0] * annotationCanvas.width;
    const y = box[1] * annotationCanvas.height;
    const width = box[2] * annotationCanvas.width;
    const height = box[3] * annotationCanvas.height;
    context.save();
    context.globalAlpha = 0.16;
    context.fillStyle = color;
    context.fillRect(x, y, width, height);
    context.restore();
    context.strokeStyle = color;
    context.lineWidth = Math.max(2, annotationCanvas.width / 400);
    context.strokeRect(x, y, width, height);
    if (label) {
        context.font = `bold ${Math.max(11, annotationCanvas.width / 45)}px sans-serif`;
        const textWidth = context.measureText(label).width + 8;
        const textY = Math.max(0, y - 22);
        context.fillStyle = color;
        context.fillRect(x, textY, textWidth, 20);
        context.fillStyle = "#fff";
        context.fillText(label, x + 4, textY + 14);
    }
}

function updateAnnotationStatus() {
    const item = queuedImages[currentImageIndex];
    if (!item) return;
    const boxCount = queuedImages.reduce((total, image) => total + image.annotations.length, 0);
    annotationPosition.textContent = `Imagen ${currentImageIndex + 1} de ${queuedImages.length} · ${item.annotations.length} ${item.annotations.length === 1 ? "objeto" : "objetos"}`;
    annotationStatus.textContent = item.annotations.length
        ? `${boxCount} ${boxCount === 1 ? "caja guardada" : "cajas guardadas"}. Puedes etiquetar y dibujar otro objeto.`
        : "Selecciona etiqueta y cara, y dibuja una caja para cada objeto.";
}

function canvasPoint(event) {
    const bounds = annotationCanvas.getBoundingClientRect();
    return {
        x: Math.max(0, Math.min(annotationCanvas.width, (event.clientX - bounds.left) * annotationCanvas.width / bounds.width)),
        y: Math.max(0, Math.min(annotationCanvas.height, (event.clientY - bounds.top) * annotationCanvas.height / bounds.height))
    };
}

annotationCanvas.addEventListener("pointerdown", event => {
    if (!queuedImages[currentImageIndex] || !annotationImage) return;
    if (!denominationSelect.value) {
        annotationStatus.textContent = "Selecciona la denominación de este objeto antes de dibujar.";
        return;
    }
    drawingStart = canvasPoint(event);
    drawingCurrent = drawingStart;
    const [type, rawValue] = denominationSelect.value.split("_");
    drawingLabel = {
        className: denominationSelect.value,
        type,
        value: Number(rawValue),
        side: sideSelect.value
    };
    annotationCanvas.setPointerCapture(event.pointerId);
    drawAnnotation([drawingStart.x / annotationCanvas.width, drawingStart.y / annotationCanvas.height, 0, 0]);
});

annotationCanvas.addEventListener("pointermove", event => {
    if (!drawingStart) return;
    drawingCurrent = canvasPoint(event);
    const left = Math.min(drawingStart.x, drawingCurrent.x);
    const top = Math.min(drawingStart.y, drawingCurrent.y);
    drawAnnotation([left / annotationCanvas.width, top / annotationCanvas.height,
        Math.abs(drawingCurrent.x - drawingStart.x) / annotationCanvas.width,
        Math.abs(drawingCurrent.y - drawingStart.y) / annotationCanvas.height]);
});

function finishAnnotation(event) {
    if (!drawingStart) return;
    drawingCurrent = canvasPoint(event);
    const left = Math.min(drawingStart.x, drawingCurrent.x);
    const top = Math.min(drawingStart.y, drawingCurrent.y);
    const width = Math.abs(drawingCurrent.x - drawingStart.x);
    const height = Math.abs(drawingCurrent.y - drawingStart.y);
    drawingStart = null;
    drawingCurrent = null;
    if (width < 4 || height < 4) {
        annotationStatus.textContent = "El recuadro es demasiado pequeño; vuelve a dibujarlo.";
        drawingLabel = null;
        drawAnnotation();
        return;
    }
    queuedImages[currentImageIndex].annotations.push({
        ...drawingLabel,
        bbox: [
            left / annotationCanvas.width,
            top / annotationCanvas.height,
            width / annotationCanvas.width,
            height / annotationCanvas.height
        ]
    });
    drawingLabel = null;
    renderQueue();
}

annotationCanvas.addEventListener("pointerup", finishAnnotation);
annotationCanvas.addEventListener("pointercancel", finishAnnotation);
annotationUndo.addEventListener("click", () => {
    const item = queuedImages[currentImageIndex];
    if (!item) return;
    item.annotations.pop();
    renderQueue();
});
annotationClear.addEventListener("click", () => {
    const item = queuedImages[currentImageIndex];
    if (!item) return;
    item.annotations = [];
    renderQueue();
});
annotationPrevious.addEventListener("click", () => {
    if (currentImageIndex <= 0) return;
    currentImageIndex -= 1;
    renderQueue();
});
annotationNext.addEventListener("click", () => {
    if (currentImageIndex >= queuedImages.length - 1) return;
    currentImageIndex += 1;
    renderQueue();
});

function addFiles(files) {
    const rejected = [];
    for (const file of files) {
        if (!file.type.startsWith("image/")) {
            rejected.push(`${file.name}: no es una imagen`);
        } else if (file.size === 0 || file.size > MAX_IMAGE_SIZE) {
            rejected.push(`${file.name}: debe pesar menos de 20 MB`);
        } else {
            queuedImages.push({ file, previewUrl: URL.createObjectURL(file), annotations: [] });
        }
    }
    uploadStatus.textContent = rejected.length
        ? `No se agregaron ${rejected.length} archivos: ${rejected.slice(0, 2).join("; ")}.`
        : "Puedes seleccionar varias imágenes del mismo tipo y cara.";
    renderQueue();
    if (queuedImages.length > 0 && !uploadDialog.open) uploadDialog.showModal();
}

function saveImageBatch(images) {
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(IMAGE_STORE, "readwrite");
        const store = transaction.objectStore(IMAGE_STORE);
        for (const item of images) {
            store.add({
                fileName: item.file.name,
                image: item.file,
                annotations: item.annotations,
                createdAt: item.createdAt || new Date().toISOString()
            });
        }
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("No se pudieron guardar las imágenes."));
        transaction.onabort = () => reject(transaction.error || new Error("Se canceló el guardado."));
    });
}

function normalizeHeader(value) {
    return String(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function parseCsv(text) {
    const source = text.replace(/^\uFEFF/, "");
    const firstLine = source.split(/\r?\n/, 1)[0] || "";
    let delimiter = ",";
    let quoted = false;
    for (let index = 0; index < firstLine.length; index++) {
        if (firstLine[index] === '"') {
            if (quoted && firstLine[index + 1] === '"') index++;
            else quoted = !quoted;
        } else if (!quoted && (firstLine[index] === ";" || firstLine[index] === "\t")) {
            delimiter = firstLine[index];
            break;
        }
    }

    const rows = [];
    let row = [];
    let field = "";
    quoted = false;
    for (let index = 0; index < source.length; index++) {
        const character = source[index];
        if (character === '"') {
            if (quoted && source[index + 1] === '"') {
                field += '"';
                index++;
            } else {
                quoted = !quoted;
            }
        } else if (!quoted && character === delimiter) {
            row.push(field);
            field = "";
        } else if (!quoted && (character === "\n" || character === "\r")) {
            if (character === "\r" && source[index + 1] === "\n") index++;
            row.push(field);
            if (row.some(value => value.trim())) rows.push(row);
            row = [];
            field = "";
        } else {
            field += character;
        }
    }
    if (quoted) throw new Error("El CSV tiene una comilla sin cerrar.");
    row.push(field);
    if (row.some(value => value.trim())) rows.push(row);
    return { rows, delimiter };
}

function findColumn(headers, ...names) {
    const wanted = new Set(names.map(normalizeHeader));
    return headers.findIndex(header => wanted.has(normalizeHeader(header)));
}

function cellValue(row, index) {
    return index >= 0 ? String(row[index] || "").trim() : "";
}

function normalizeFileReference(value) {
    return String(value).replace(/\\/g, "/").split("/").pop().trim().toLocaleLowerCase();
}

function parseCoordinate(value, delimiter) {
    const normalized = delimiter !== "," ? String(value).replace(",", ".") : String(value);
    return Number(normalized);
}

function parseCsvAnnotations(csvText, imageFiles) {
    const { rows, delimiter } = parseCsv(csvText);
    if (rows.length < 2) throw new Error("El CSV no contiene filas de anotaciones.");
    const headers = rows[0];
    const fileColumns = [
        findColumn(headers, "archivo_original", "archivoOriginal", "original_filename", "originalFileName"),
        findColumn(headers, "archivo", "imagen", "image", "filename", "fileName", "file")
    ].filter(index => index >= 0);
    const classColumn = findColumn(headers, "clase", "class", "className", "etiqueta");
    const typeColumn = findColumn(headers, "tipo", "type");
    const valueColumn = findColumn(headers, "valor_mxn", "valor", "value", "denominacion", "denomination");
    const sideColumn = findColumn(headers, "cara", "side", "face");
    const bboxColumns = [
        findColumn(headers, "bbox_x", "x"),
        findColumn(headers, "bbox_y", "y"),
        findColumn(headers, "bbox_width", "bbox_ancho", "width", "ancho"),
        findColumn(headers, "bbox_height", "bbox_alto", "height", "alto")
    ];
    const bboxColumn = findColumn(headers, "bbox", "bounding_box", "boundingBox");
    if (!fileColumns.length || sideColumn < 0 ||
        (bboxColumns.some(index => index < 0) && bboxColumn < 0) ||
        (classColumn < 0 && (typeColumn < 0 || valueColumn < 0))) {
        throw new Error("El CSV debe incluir archivo, clase, cara y las cuatro coordenadas de cada caja.");
    }

    const availableFiles = new Map();
    for (const file of imageFiles) {
        if (!file.type.startsWith("image/")) throw new Error(`${file.name} no es un archivo de imagen.`);
        if (file.size === 0 || file.size > MAX_IMAGE_SIZE) throw new Error(`${file.name} debe pesar menos de 20 MB.`);
        availableFiles.set(normalizeFileReference(file.name), file);
    }

    const grouped = new Map();
    const errors = [];
    rows.slice(1).forEach((row, rowIndex) => {
        const lineNumber = rowIndex + 2;
        const references = fileColumns.map(index => cellValue(row, index)).filter(Boolean);
        const imageFile = references.map(normalizeFileReference).map(name => availableFiles.get(name)).find(Boolean);
        if (!imageFile) {
            errors.push(`Fila ${lineNumber}: falta seleccionar la imagen "${references[0] || "sin nombre"}".`);
            return;
        }

        let className = cellValue(row, classColumn).toLowerCase();
        if (!ALL_PROJECT_CLASSES.includes(className)) {
            const type = cellValue(row, typeColumn).toLowerCase().replace(/s$/, "");
            const value = cellValue(row, valueColumn).replace(/[^\d]/g, "");
            className = `${type}_${value}`;
        }
        if (!ALL_PROJECT_CLASSES.includes(className)) {
            errors.push(`Fila ${lineNumber}: la clase o denominación no es válida.`);
            return;
        }

        const [type, rawValue] = className.split("_");
        const providedType = cellValue(row, typeColumn).toLowerCase().replace(/s$/, "");
        const providedValue = cellValue(row, valueColumn).replace(/[^\d]/g, "");
        if ((providedType && providedType !== type) || (providedValue && Number(providedValue) !== Number(rawValue))) {
            errors.push(`Fila ${lineNumber}: el tipo o valor no coincide con la clase ${className}.`);
            return;
        }

        const sideValue = normalizeHeader(cellValue(row, sideColumn));
        const side = ["anverso", "frente", "front", "obverse"].some(value => sideValue.startsWith(value))
            ? "anverso"
            : ["reverso", "reversa", "back", "reverse", "atras"].some(value => sideValue.startsWith(value))
                ? "reverso"
                : null;
        if (!side) {
            errors.push(`Fila ${lineNumber}: la cara debe ser anverso/frente o reverso.`);
            return;
        }

        let bbox;
        if (bboxColumns.every(index => index >= 0)) {
            bbox = bboxColumns.map(index => parseCoordinate(cellValue(row, index), delimiter));
        } else {
            const rawBox = cellValue(row, bboxColumn);
            try {
                bbox = JSON.parse(rawBox);
            } catch {
                bbox = rawBox.replace(/[\[\]()]/g, "").split(/[,\s;]+/).map(value => parseCoordinate(value, delimiter));
            }
        }
        if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite) ||
            bbox[0] < 0 || bbox[1] < 0 || bbox[2] <= 0 || bbox[3] <= 0 ||
            bbox[0] + bbox[2] > 1.000001 || bbox[1] + bbox[3] > 1.000001) {
            errors.push(`Fila ${lineNumber}: la caja debe tener cuatro coordenadas normalizadas entre 0 y 1.`);
            return;
        }

        let image = grouped.get(imageFile.name);
        if (!image) {
            image = { file: imageFile, annotations: [], createdAt: new Date().toISOString() };
            grouped.set(imageFile.name, image);
        }
        image.annotations.push({ className, type, value: Number(rawValue), side, bbox });
    });

    if (errors.length) {
        const missing = errors.some(error => error.includes("falta seleccionar la imagen"));
        const summary = errors.slice(0, 3).join(" ");
        throw new Error(`${summary}${errors.length > 3 ? ` Y ${errors.length - 3} error(es) más.` : ""}${missing ? " Selecciona el CSV junto con todas las imágenes referenciadas." : ""}`);
    }
    return [...grouped.values()];
}

async function importDatasetCsv(files) {
    const csvFiles = files.filter(file => file.name.toLowerCase().endsWith(".csv"));
    if (csvFiles.length !== 1) throw new Error("Selecciona exactamente un CSV y las imágenes que aparecen en él.");
    const imageFiles = files.filter(file => file !== csvFiles[0]);
    const images = parseCsvAnnotations(await csvFiles[0].text(), imageFiles);
    await saveImageBatch(images);
    await refreshDataset();
    return images.length;
}

function captureDatasetPhoto() {
    if (!cameraVideo.videoWidth || cameraVideo.readyState < 2) {
        datasetMessage.textContent = "Activa la cámara y espera a que aparezca la imagen antes de tomar la foto.";
        datasetMessage.classList.add("is-error");
        return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = cameraVideo.videoWidth;
    canvas.height = cameraVideo.videoHeight;
    canvas.getContext("2d").drawImage(cameraVideo, 0, 0);
    canvas.toBlob(blob => {
        if (!blob) {
            datasetMessage.textContent = "No se pudo capturar la foto. Inténtalo de nuevo.";
            datasetMessage.classList.add("is-error");
            return;
        }
        const file = new File([blob], `captura-${Date.now()}.jpg`, { type: "image/jpeg" });
        denominationSelect.value = "";
        sideSelect.value = "anverso";
        addFiles([file]);
        uploadStatus.textContent = "Foto capturada. Selecciona billete o moneda, cantidad y cara; después dibuja la caja del objeto.";
        datasetMessage.textContent = "Foto agregada al etiquetador. Define su denominación, cara y recuadro; guardarla no reentrena el detector.";
        datasetMessage.classList.remove("is-error");
    }, "image/jpeg", 0.92);
}

function updateDatasetSummary(images) {
    const annotations = images.flatMap(getAnnotations);
    const bills = annotations.filter(item => item.type === "billete").length;
    const coins = annotations.length - bills;
    const front = annotations.filter(item => item.side === "anverso").length;
    const back = annotations.length - front;
    datasetCount.textContent = String(images.length);
    datasetCountLabel.textContent = images.length === 1 ? "imagen en la base local" : "imágenes en la base local";
    datasetBreakdown.textContent = `Objetos: ${annotations.length} · Billetes: ${bills} · Monedas: ${coins} · Anversos: ${front} · Reversos: ${back}`;
    libraryButton.disabled = images.length === 0;
    exportButton.disabled = images.length === 0;
}

function getClassLabel(item) {
    return `${item.type === "billete" ? "Billete" : "Moneda"} de $${item.value.toLocaleString("es-MX")}`;
}

function makeDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function imageFileName(item) {
    const extension = item.fileName.split(".").pop().replace(/[^a-z0-9]/gi, "").toLowerCase() || "jpg";
    return `mxn_imagen_${item.id}.${extension}`;
}

async function renderGallery() {
    galleryUrls.forEach(url => URL.revokeObjectURL(url));
    galleryUrls = [];
    gallery.replaceChildren();
    const images = await getAllImages();
    libraryCount.textContent = `${images.length} ${images.length === 1 ? "imagen" : "imágenes"}`;
    libraryEmpty.hidden = images.length > 0;
    exportButton.disabled = images.length === 0;
    if (libraryCoverage) {
        const sidesByClass = new Map(ALL_PROJECT_CLASSES.map(name => [name, new Set()]));
        for (const img of images) {
            for (const ann of getAnnotations(img)) {
                sidesByClass.get(ann.className)?.add(ann.side);
            }
        }
        const complete = ALL_PROJECT_CLASSES.filter(name => sidesByClass.get(name).size === 2);
        const pending = ALL_PROJECT_CLASSES.filter(name => sidesByClass.get(name).size < 2);
        libraryCoverage.textContent = pending.length
            ? `Cobertura completa (anverso + reverso): ${complete.length}/11 clases. Faltan: ${pending.join(", ")}.`
            : "Cobertura completa: las 11 denominaciones tienen anverso y reverso.";
    }

    for (const item of images.sort((left, right) => right.id - left.id)) {
        const card = document.createElement("article");
        card.className = "gallery-item";
        const annotations = getAnnotations(item);
        const image = document.createElement("img");
        image.src = URL.createObjectURL(item.image);
        image.alt = annotations.map(annotation => `${getClassLabel(annotation)}, ${annotation.side}`).join("; ");
        image.loading = "lazy";
        galleryUrls.push(image.src);
        const caption = document.createElement("div");
        caption.className = "gallery-caption";
        const label = document.createElement("strong");
        label.textContent = `Imagen ${item.id} · ${annotations.length} ${annotations.length === 1 ? "objeto" : "objetos"}`;
        caption.append(label);
        annotations.forEach((annotation, index) => {
            const details = document.createElement("span");
            const [x, y, width, height] = annotation.bbox;
            details.textContent = `${index + 1}. ${getClassLabel(annotation)} · ${annotation.side} · caja ${[x, y, width, height].map(value => value.toFixed(2)).join(", ")}`;
            caption.append(details);
        });
        const fileName = document.createElement("span");
        fileName.textContent = item.fileName;
        caption.append(fileName);
        const actions = document.createElement("div");
        actions.className = "gallery-actions";
        const download = document.createElement("button");
        download.type = "button";
        download.textContent = "Descargar";
        download.addEventListener("click", () => makeDownload(item.image, imageFileName(item)));
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "delete-image";
        remove.textContent = "Eliminar";
        remove.addEventListener("click", async () => {
            await deleteImage(item.id);
            await refreshDataset();
            await renderGallery();
            libraryStatus.textContent = "Imagen eliminada de la base local.";
        });
        actions.append(download, remove);
        card.append(image, caption, actions);
        gallery.append(card);
    }
}

function deleteImage(id) {
    return new Promise((resolve, reject) => {
        const transaction = database.transaction(IMAGE_STORE, "readwrite");
        transaction.objectStore(IMAGE_STORE).delete(id);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("No se pudo eliminar la imagen."));
    });
}

async function refreshDataset() {
    const images = await getAllImages();
    updateDatasetSummary(images);
}

function csvEscape(value) {
    return `"${String(value).replaceAll('"', '""')}"`;
}

async function exportManifest() {
    const images = await getAllImages();
    const rows = [["archivo", "archivo_original", "objeto", "clase", "tipo", "valor_mxn", "cara", "bbox_x", "bbox_y", "bbox_width", "bbox_height", "fecha"]];
    for (const item of images) {
        getAnnotations(item).forEach((annotation, index) => rows.push([
            imageFileName(item), item.fileName, index + 1, annotation.className, annotation.type,
            annotation.value, annotation.side, ...annotation.bbox, item.createdAt
        ]));
    }
    const csv = `\uFEFF${rows.map(row => row.map(csvEscape).join(",")).join("\r\n")}`;
    makeDownload(new Blob([csv], { type: "text/csv;charset=utf-8" }), "etiquetas-dataset-mxn.csv");
}

fileInput.addEventListener("change", () => addFiles([...fileInput.files]));
datasetButton.addEventListener("click", () => fileInput.click());
importButton.addEventListener("click", () => {
    datasetMessage.textContent = "Selecciona un CSV y, en el mismo selector, todas las imágenes que el CSV referencia.";
    datasetMessage.classList.remove("is-error");
    importFilesInput.click();
});
importFilesInput.addEventListener("change", async () => {
    if (!importFilesInput.files.length) return;
    importButton.disabled = true;
    datasetMessage.textContent = "Validando CSV e imágenes…";
    datasetMessage.classList.remove("is-error");
    try {
        const imageCount = await importDatasetCsv([...importFilesInput.files]);
        datasetMessage.textContent = `Importación lista: ${imageCount} ${imageCount === 1 ? "imagen agregada" : "imágenes agregadas"} a la base local. El detector no se actualiza hasta volver a entrenarlo.`;
    } catch (error) {
        console.error("No se pudo importar el CSV del dataset:", error);
        datasetMessage.textContent = error.message || "No se pudo importar el CSV.";
        datasetMessage.classList.add("is-error");
    } finally {
        importFilesInput.value = "";
        importButton.disabled = !database;
    }
});
photoButton.addEventListener("click", captureDatasetPhoto);
window.addEventListener("camera-availability", event => {
    photoButton.disabled = !database || !event.detail?.available;
});
[uploadClose, uploadCancel].forEach(button => button.addEventListener("click", () => uploadDialog.close()));
uploadDialog.addEventListener("close", clearQueue);
denominationSelect.addEventListener("change", () => {
    if (!denominationSelect.value) return;
    annotationStatus.textContent = `Siguiente caja: ${denominationSelect.options[denominationSelect.selectedIndex].text}.`;
});
sideSelect.addEventListener("change", () => {
    if (!denominationSelect.value) return;
    annotationStatus.textContent = `Siguiente caja: ${denominationSelect.options[denominationSelect.selectedIndex].text} · ${sideSelect.options[sideSelect.selectedIndex].text}.`;
});

saveButton.addEventListener("click", async () => {
    if (!database || !queuedImages.length || queuedImages.some(item => item.annotations.length === 0)) return;
    saveButton.disabled = true;
    try {
        const quantity = queuedImages.length;
        await saveImageBatch(queuedImages);
        await refreshDataset();
        uploadDialog.close();
        datasetMessage.textContent = `${quantity} ${quantity === 1 ? "imagen guardada" : "imágenes guardadas"}. Para que el detector las use, exporta el dataset y vuelve a entrenar el modelo en Windows.`;
        datasetMessage.classList.remove("is-error");
    } catch (error) {
        console.error("No se pudo guardar el lote:", error);
        uploadStatus.textContent = error.message || "No se pudo guardar el lote.";
    } finally {
        updateSaveButton();
    }
});

libraryButton.addEventListener("click", async () => {
    try {
        await renderGallery();
        libraryStatus.textContent = "";
        libraryDialog.showModal();
    } catch (error) {
        datasetMessage.textContent = error.message || "No se pudo abrir la base de imágenes.";
        datasetMessage.classList.add("is-error");
    }
});
libraryClose.addEventListener("click", () => libraryDialog.close());
libraryDialog.addEventListener("close", () => {
    galleryUrls.forEach(url => URL.revokeObjectURL(url));
    galleryUrls = [];
});
exportButton.addEventListener("click", exportManifest);

openDatasetDatabase()
    .then(refreshDataset)
    .then(() => {
        datasetMessage.textContent = "Las fotos se guardan en este dispositivo; el detector no aprende de ellas hasta volver a entrenarlo.";
        importButton.disabled = false;
        photoButton.disabled = !cameraVideo.videoWidth || cameraVideo.readyState < 2;
    })
    .catch(error => {
        console.error("No se pudo iniciar la base local:", error);
        datasetButton.disabled = true;
        importButton.disabled = true;
        photoButton.disabled = true;
        datasetMessage.textContent = "No se pudo abrir la base local de imágenes.";
        datasetMessage.classList.add("is-error");
    });
