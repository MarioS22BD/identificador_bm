(() => {
    const MODEL_PATH = "./models/currency_detector/currency_detector.onnx";
    const LABELS_PATH = "./models/currency_detector/labels.json";
    const METADATA_PATH = "./models/currency_detector/model_metadata.json";
    const LOCAL_ORT_PATH = "./vendor/ort.min.js";
    const CDN_ORT_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort.min.js";
    const MIN_CONFIDENCE = 0.25;
    const NMS_IOU_THRESHOLD = 0.45;
    const MAX_DETECTIONS = 20;
    const TARGET_INTERVAL_MS = 120;

    let session = null;
    let labels = null;
    let inputSize = 320;
    let inputName = null;
    let modelReady = false;
    let running = false;
    let loopTimer = null;
    let videoElement = null;
    let statusCallback = null;

    function notifyStatus(state, detail) {
        if (typeof statusCallback === "function") statusCallback(state, detail);
    }

    function loadScript(src) {
        return new Promise((resolve, reject) => {
            const existing = document.querySelector(`script[data-ort-src="${src}"]`);
            if (existing && window.ort) {
                resolve();
                return;
            }
            const script = document.createElement("script");
            script.src = src;
            script.async = true;
            script.dataset.ortSrc = src;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
            document.head.append(script);
        });
    }

    async function ensureOrtLoaded() {
        if (window.ort) return window.ort;
        try {
            const localHead = await fetch(LOCAL_ORT_PATH, { method: "HEAD" });
            if (localHead.ok) {
                await loadScript(LOCAL_ORT_PATH);
                if (window.ort) return window.ort;
            }
        } catch {
            // Continúa con el runtime en red si está disponible.
        }
        if (!navigator.onLine) {
            throw new Error("Falta el runtime local vendor/ort.min.js para usar el detector sin conexión.");
        }
        await loadScript(CDN_ORT_URL);
        if (!window.ort) throw new Error("ONNX Runtime Web no se inicializó correctamente.");
        return window.ort;
    }

    async function checkLocalModelFiles() {
        const [modelResponse, labelsResponse] = await Promise.all([
            fetch(MODEL_PATH, { method: "HEAD", cache: "no-store" }),
            fetch(LABELS_PATH, { cache: "no-store" })
        ]);
        if (!modelResponse.ok || !labelsResponse.ok) return null;
        const parsedLabels = await labelsResponse.json();
        if (!parsedLabels || typeof parsedLabels !== "object" || !Object.keys(parsedLabels).length) {
            throw new Error("labels.json no contiene etiquetas válidas.");
        }
        let metadata = null;
        try {
            const response = await fetch(METADATA_PATH, { cache: "no-store" });
            if (response.ok) metadata = await response.json();
        } catch {
            // La metadata es opcional; el tamaño de entrada predeterminado es 320.
        }
        return { labels: parsedLabels, metadata };
    }

    async function initDetector(onStatus) {
        statusCallback = onStatus;
        try {
            const found = await checkLocalModelFiles();
            if (!found) {
                notifyStatus("missing", {
                    badge: "Modelo no instalado",
                    title: "Detección no disponible",
                    description: "Entrena el detector y coloca currency_detector.onnx y labels.json en models/currency_detector/."
                });
                return false;
            }

            notifyStatus("loading", {
                badge: "Cargando modelo…",
                title: "Inicializando ONNX Runtime",
                description: "Cargando el detector local en este dispositivo."
            });

            labels = found.labels;
            inputSize = Number(found.metadata?.input_size) || 320;
            if (!Number.isInteger(inputSize) || inputSize < 32) {
                throw new Error("model_metadata.json contiene un input_size inválido.");
            }

            const ort = await ensureOrtLoaded();
            const wasmBase = new URL("./vendor/", window.location.href);
            ort.env.wasm.wasmPaths = {
                mjs: new URL("ort-wasm-simd-threaded.jsep.mjs", wasmBase).href,
                wasm: new URL("ort-wasm-simd-threaded.jsep.wasm", wasmBase).href
            };
            ort.env.wasm.numThreads = 1;
            ort.env.wasm.simd = true;
            session = await ort.InferenceSession.create(MODEL_PATH, {
                executionProviders: ["wasm"],
                graphOptimizationLevel: "all"
            });
            inputName = session.inputNames[0];
            if (!inputName || !session.outputNames.length) {
                throw new Error("El modelo ONNX no declara entradas y salidas compatibles.");
            }

            const warmup = new ort.Tensor(
                "float32",
                new Float32Array(3 * inputSize * inputSize),
                [1, 3, inputSize, inputSize]
            );
            try {
                const outputs = await session.run({ [inputName]: warmup });
                Object.values(outputs).forEach(tensor => tensor.dispose());
            } finally {
                warmup.dispose();
            }

            modelReady = true;
            notifyStatus("ready", {
                badge: "Detector experimental · CPU",
                title: "Modelo experimental listo",
                description: "El detector puede confundir denominaciones. Confirma cada lectura antes de usarla."
            });
            return true;
        } catch (error) {
            console.error("Error inicializando el detector local:", error);
            modelReady = false;
            notifyStatus("error", {
                badge: "Error en modelo",
                title: "No se pudo cargar el modelo",
                description: error.message || "Verifica los archivos ONNX y el runtime en vendor/."
            });
            return false;
        }
    }

    function createInput(video, ort) {
        const width = video.videoWidth;
        const height = video.videoHeight;
        const scale = Math.min(inputSize / width, inputSize / height);
        const resizedWidth = width * scale;
        const resizedHeight = height * scale;
        const padX = (inputSize - resizedWidth) / 2;
        const padY = (inputSize - resizedHeight) / 2;
        const canvas = document.createElement("canvas");
        canvas.width = inputSize;
        canvas.height = inputSize;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.fillStyle = "rgb(114, 114, 114)";
        context.fillRect(0, 0, inputSize, inputSize);
        context.drawImage(video, padX, padY, resizedWidth, resizedHeight);

        const pixels = context.getImageData(0, 0, inputSize, inputSize).data;
        const planeSize = inputSize * inputSize;
        const inputData = new Float32Array(3 * planeSize);
        for (let pixel = 0; pixel < planeSize; pixel++) {
            const offset = pixel * 4;
            inputData[pixel] = pixels[offset] / 255;
            inputData[planeSize + pixel] = pixels[offset + 1] / 255;
            inputData[2 * planeSize + pixel] = pixels[offset + 2] / 255;
        }
        return {
            tensor: new ort.Tensor("float32", inputData, [1, 3, inputSize, inputSize]),
            width,
            height,
            scale,
            padX,
            padY
        };
    }

    function intersectionOverUnion(left, right) {
        const x1 = Math.max(left.bbox[0], right.bbox[0]);
        const y1 = Math.max(left.bbox[1], right.bbox[1]);
        const x2 = Math.min(left.bbox[0] + left.bbox[2], right.bbox[0] + right.bbox[2]);
        const y2 = Math.min(left.bbox[1] + left.bbox[3], right.bbox[1] + right.bbox[3]);
        const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
        const leftArea = left.bbox[2] * left.bbox[3];
        const rightArea = right.bbox[2] * right.bbox[3];
        return intersection / Math.max(1e-8, leftArea + rightArea - intersection);
    }

    function suppressOverlaps(detections) {
        const selected = [];
        detections.sort((left, right) => right.score - left.score);
        for (const detection of detections) {
            if (selected.some(item =>
                item.className === detection.className &&
                intersectionOverUnion(item, detection) > NMS_IOU_THRESHOLD
            )) continue;
            selected.push(detection);
            if (selected.length >= MAX_DETECTIONS) break;
        }
        return selected;
    }

    function decodeOutput(output, frame) {
        const shape = output.dims;
        const classCount = Object.keys(labels).length;
        const featureCount = 4 + classCount;
        if (shape.length !== 3 || shape[0] !== 1) {
            throw new Error(`Forma ONNX no compatible: [${shape.join(", ")}].`);
        }
        const channelFirst = shape[1] === featureCount;
        const channelLast = shape[2] === featureCount;
        if (!channelFirst && !channelLast) {
            throw new Error(`El modelo devuelve ${shape.join("x")} y se esperaban ${featureCount} características.`);
        }
        const anchorCount = channelFirst ? shape[2] : shape[1];
        const data = output.data;
        const valueAt = (anchor, feature) => channelFirst
            ? data[feature * anchorCount + anchor]
            : data[anchor * featureCount + feature];
        const candidates = [];

        for (let anchor = 0; anchor < anchorCount; anchor++) {
            let classId = -1;
            let score = MIN_CONFIDENCE;
            for (let index = 0; index < classCount; index++) {
                const candidateScore = valueAt(anchor, index + 4);
                if (candidateScore > score) {
                    score = candidateScore;
                    classId = index;
                }
            }
            const className = labels[String(classId)];
            if (!className) continue;

            const centerX = (valueAt(anchor, 0) - frame.padX) / frame.scale;
            const centerY = (valueAt(anchor, 1) - frame.padY) / frame.scale;
            const width = valueAt(anchor, 2) / frame.scale;
            const height = valueAt(anchor, 3) / frame.scale;
            const left = Math.max(0, Math.min(frame.width, centerX - width / 2));
            const top = Math.max(0, Math.min(frame.height, centerY - height / 2));
            const right = Math.max(0, Math.min(frame.width, centerX + width / 2));
            const bottom = Math.max(0, Math.min(frame.height, centerY + height / 2));
            if (right <= left || bottom <= top) continue;
            candidates.push({
                className,
                score,
                bbox: [
                    left / frame.width,
                    top / frame.height,
                    (right - left) / frame.width,
                    (bottom - top) / frame.height
                ]
            });
        }
        return suppressOverlaps(candidates);
    }

    async function runSingleInference() {
        if (!modelReady || !session || !videoElement || videoElement.readyState < 2 || !videoElement.videoWidth) {
            return;
        }
        const ort = window.ort;
        const startTime = performance.now();
        const frame = createInput(videoElement, ort);
        let outputs = null;
        try {
            outputs = await session.run({ [inputName]: frame.tensor });
            const output = outputs[session.outputNames[0]];
            if (!output) throw new Error("El modelo ONNX no devolvió su salida esperada.");
            const detections = decodeOutput(output, frame);
            const inferenceMs = Math.round(performance.now() - startTime);
            if (typeof window.publishCurrencyDetections === "function") {
                window.publishCurrencyDetections(detections, { inferenceMs });
            }
        } finally {
            if (outputs) Object.values(outputs).forEach(tensor => tensor.dispose());
            frame.tensor.dispose();
        }
    }

    function scheduleNextFrame() {
        if (!running) return;
        loopTimer = window.setTimeout(async () => {
            if (!running) return;
            try {
                await runSingleInference();
            } catch (error) {
                console.error("Error durante la inferencia:", error);
                stopLoop();
                modelReady = false;
                notifyStatus("error", {
                    badge: "Error en inferencia",
                    title: "Se detuvo la detección",
                    description: error.message || "No se pudo procesar la imagen con el modelo local."
                });
                return;
            }
            if (running) scheduleNextFrame();
        }, TARGET_INTERVAL_MS);
    }

    function startLoop(video) {
        videoElement = video;
        if (!modelReady || running) return false;
        running = true;
        scheduleNextFrame();
        return true;
    }

    function stopLoop() {
        running = false;
        if (loopTimer !== null) {
            window.clearTimeout(loopTimer);
            loopTimer = null;
        }
    }

    window.currencyDetector = {
        init: initDetector,
        start: startLoop,
        stop: stopLoop,
        isReady: () => modelReady
    };
})();
