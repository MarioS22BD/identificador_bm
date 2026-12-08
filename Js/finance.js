const BILL_SPECS = [
    { value: 20, widthMm: 120, heightMm: 65 },
    { value: 50, widthMm: 125, heightMm: 65 },
    { value: 100, widthMm: 132, heightMm: 65 },
    { value: 200, widthMm: 139, heightMm: 65 },
    { value: 500, widthMm: 146, heightMm: 65 },
    { value: 1000, widthMm: 153, heightMm: 65 }
];
const COIN_SPECS = [
    { value: 1, diameterMm: 21.0 },
    { value: 2, diameterMm: 23.0 },
    { value: 5, diameterMm: 25.5 },
    { value: 10, diameterMm: 28.0 },
    { value: 20, diameterMm: 30.0 }
];
const DENOMINATIONS = new Map([
    ...BILL_SPECS.map(spec => [`billete_${spec.value}`, {
        value: spec.value,
        type: "billete",
        realSizeMm: Math.hypot(spec.widthMm, spec.heightMm)
    }]),
    ...COIN_SPECS.map(spec => [`moneda_${spec.value}`, {
        value: spec.value,
        type: "moneda",
        realSizeMm: spec.diameterMm
    }])
]);

const FOCAL_STORAGE_KEY = "cuenta-clara-focal-ratio";
const DEFAULT_FOCAL_RATIO = 0.85;
const MIN_CONFIDENCE = 0.65;
const REPETITION_COOLDOWN_MS = 4000;
const EMPTY_GRACE_MS = 850;
const LIVE_PERSISTENCE_FRAMES = 2;

const video = document.getElementById("camera");
const canvas = document.getElementById("detections-canvas");
const cameraFrame = document.getElementById("camera-frame");
const cameraToggle = document.getElementById("camera-toggle");
const cameraState = document.getElementById("camera-state");
const cameraMessage = document.getElementById("camera-message");
const modelBadge = document.getElementById("model-state");
const modelNotice = document.getElementById("model-notice");
const resultEmpty = document.getElementById("result-empty");
const resultTitle = document.getElementById("result-title");
const resultDescription = document.getElementById("result-description");
const detectionList = document.getElementById("detection-list");
const totalLabel = document.getElementById("total-label");
const totalValue = document.getElementById("total-value");
const distanceReadout = document.getElementById("distance-readout");
const latencyReadout = document.getElementById("latency-readout");
const voiceEnabled = document.getElementById("voice-enabled");
const vibrationEnabled = document.getElementById("vibration-enabled");
const calibrateButton = document.getElementById("calibrate-distance");
const calibrationHelp = document.getElementById("calibration-help");
const modeHelp = document.getElementById("mode-help");
const networkLabel = document.getElementById("network-label");
const offlineState = document.getElementById("offline-state");

let cameraStream = null;
let announcementMode = "individual";
let lastAnnouncedSignature = "";
let lastAnnouncementAt = 0;
let candidateSignature = "";
let candidateStreak = 0;
let lastValidDetectionAt = 0;
let lastDetections = [];
let detectorStatus = {
    state: "missing",
    badge: "Modelo no instalado",
    title: "Detección no disponible",
    description: "Falta integrar y validar el modelo entrenado con imágenes de dinero mexicano."
};
let focalRatio = loadFocalRatio();
const voiceSupported = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

function loadFocalRatio() {
    try {
        const stored = Number(localStorage.getItem(FOCAL_STORAGE_KEY));
        if (Number.isFinite(stored) && stored >= 0.4 && stored <= 2.0) return stored;
    } catch {
        // Ignora errores de almacenamiento restringido.
    }
    return DEFAULT_FOCAL_RATIO;
}

function saveFocalRatio(value) {
    focalRatio = Math.max(0.4, Math.min(2.0, value));
    try {
        localStorage.setItem(FOCAL_STORAGE_KEY, String(focalRatio.toFixed(4)));
    } catch {
        // Ignora errores de almacenamiento restringido.
    }
}

function setCameraMessage(message, isError = false) {
    cameraMessage.textContent = message;
    cameraMessage.classList.toggle("is-error", isError);
}

function formatCurrency(value) {
    return new Intl.NumberFormat("es-MX", {
        style: "currency",
        currency: "MXN",
        maximumFractionDigits: 0
    }).format(value);
}

function speak(message, { priority = "normal" } = {}) {
    if (!voiceEnabled.checked || !voiceSupported || !message) return;
    if (priority === "low" && window.speechSynthesis.speaking) return;
    if (priority === "critical" || priority === "high") {
        window.speechSynthesis.cancel();
    }
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = "es-MX";
    utterance.rate = 0.94;
    window.speechSynthesis.speak(utterance);
}

function triggerHaptic(pattern) {
    if (!vibrationEnabled.checked || !("vibrate" in navigator)) return;
    navigator.vibrate(pattern);
}

function updateNetworkState() {
    const online = navigator.onLine;
    networkLabel.textContent = online ? "Aplicación disponible" : "Sin conexión";
    networkLabel.parentElement.classList.toggle("is-online", online);
    networkLabel.parentElement.classList.toggle("is-offline", !online);
    offlineState.textContent = online
        ? "La interfaz está preparada para uso sin conexión."
        : "Sin conexión · la interfaz sigue disponible.";
}

function applyDetectorStatus(state, detail) {
    detectorStatus = { state, ...detail };
    modelBadge.textContent = detail.badge || "Modelo no instalado";
    modelBadge.classList.toggle("is-ready", state === "ready");
    modelBadge.classList.toggle("is-error", state === "error");

    if (state === "ready") {
        modelNotice.textContent = "Detector experimental: puede confundir denominaciones. Confirma la lectura; el video se procesa localmente.";
        latencyReadout.textContent = "Inferencia: lista (local)";
    } else if (state === "error") {
        modelNotice.textContent = detail.description;
        latencyReadout.textContent = "Inferencia: error de carga";
    } else {
        modelNotice.textContent = "No se simulan predicciones. La cámara funciona como vista previa hasta que se agregue el detector local.";
        latencyReadout.textContent = "Inferencia: local pendiente";
    }

    if (!lastDetections.length) {
        resultTitle.textContent = detail.title;
        resultDescription.textContent = detail.description;
    }
}

function updateCameraState(isLive) {
    cameraState.classList.toggle("is-live", isLive);
    cameraState.lastChild.textContent = isLive ? " Cámara activa" : " Cámara apagada";
    cameraFrame.classList.toggle("is-live", isLive);
    cameraToggle.textContent = isLive ? "Desactivar cámara" : "Activar cámara";
    window.dispatchEvent(new CustomEvent("camera-availability", { detail: { available: isLive } }));
}

async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
        setCameraMessage("La cámara requiere HTTPS o localhost y un navegador compatible.", true);
        return;
    }

    cameraToggle.disabled = true;
    setCameraMessage("Solicitando permiso para usar la cámara…");
    try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }
        });
        video.srcObject = cameraStream;
        await video.play();
        updateCameraState(true);

        const startedDetector = window.currencyDetector?.start(video);
        if (startedDetector) {
            setCameraMessage("Cámara y detector local activos.");
                speak("Detector experimental activo. Confirma la denominación porque puede equivocarse.", { priority: "high" });
        } else {
            setCameraMessage("Vista previa local activa. El detector entrenado aún no está instalado.");
            speak("Cámara activa. El reconocimiento de dinero estará disponible al instalar el modelo local.", { priority: "high" });
        }
    } catch (error) {
        console.error("No se pudo iniciar la cámara:", error);
        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            cameraStream = null;
        }
        video.srcObject = null;
        updateCameraState(false);
        const message = error.name === "NotAllowedError"
            ? "Permite el acceso a la cámara en la configuración del navegador."
            : error.name === "NotFoundError"
                ? "No se encontró una cámara disponible."
                : "No se pudo iniciar la cámara. Comprueba los permisos e inténtalo de nuevo.";
        setCameraMessage(message, true);
    } finally {
        cameraToggle.disabled = false;
    }
}

function stopCamera() {
    window.currencyDetector?.stop();
    if (cameraStream) {
        for (const track of cameraStream.getTracks()) track.stop();
        cameraStream = null;
    }
    video.srcObject = null;
    updateCameraState(false);
    clearDetections();
    setCameraMessage("La cámara está apagada.");
}

function clearDetections() {
    const context = canvas.getContext("2d");
    context?.clearRect(0, 0, canvas.width, canvas.height);
    detectionList.hidden = true;
    detectionList.replaceChildren();
    resultEmpty.hidden = false;
    resultTitle.textContent = detectorStatus.title;
    resultDescription.textContent = detectorStatus.description;
    totalLabel.textContent = "Monto detectado";
    totalValue.textContent = "—";
    distanceReadout.textContent = "Distancia: —";
    calibrateButton.disabled = true;
    lastAnnouncedSignature = "";
    candidateSignature = "";
    candidateStreak = 0;
    lastDetections = [];
}

function getFrameDimensions() {
    return {
        width: video.videoWidth || 1280,
        height: video.videoHeight || 720
    };
}

function measureDetectionPixels(detection) {
    const { width, height } = getFrameDimensions();
    const boxWidthPx = detection.bbox.width * width;
    const boxHeightPx = detection.bbox.height * height;
    return detection.type === "billete"
        ? Math.hypot(boxWidthPx, boxHeightPx)
        : Math.max(boxWidthPx, boxHeightPx);
}

function estimateDistance(detection) {
    const { width } = getFrameDimensions();
    const pixelSize = measureDetectionPixels(detection);
    if (!Number.isFinite(pixelSize) || pixelSize <= 4) {
        return { distanceCm: null, zone: "unknown", label: "Distancia no disponible" };
    }
    const focalPx = focalRatio * width;
    const distanceCm = Math.round((detection.realSizeMm * focalPx) / (pixelSize * 10));
    if (distanceCm < 12) {
        return { distanceCm, zone: "close", label: `Muy cerca (~${distanceCm} cm)` };
    }
    if (distanceCm > 45) {
        return { distanceCm, zone: "far", label: `Lejos (~${distanceCm} cm)` };
    }
    return { distanceCm, zone: "optimal", label: `~${distanceCm} cm` };
}

function normalizeDetection(item) {
    const denomination = DENOMINATIONS.get(item.className);
    const score = Number(item.score);
    const box = Array.isArray(item.bbox)
        ? { x: Number(item.bbox[0]), y: Number(item.bbox[1]), width: Number(item.bbox[2]), height: Number(item.bbox[3]) }
        : item.bbox;

    if (!denomination || !Number.isFinite(score) || score < MIN_CONFIDENCE || !box) return null;
    const normalizedBox = {
        x: Number(box.x), y: Number(box.y), width: Number(box.width), height: Number(box.height)
    };
    if (!Object.values(normalizedBox).every(Number.isFinite)) return null;
    if (normalizedBox.width <= 0 || normalizedBox.height <= 0) return null;

    const base = { ...denomination, className: item.className, score, bbox: normalizedBox };
    return { ...base, distance: estimateDistance(base) };
}

function drawDetections(detections) {
    if (!video.videoWidth || !video.videoHeight) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.lineWidth = Math.max(3, canvas.width / 320);
    context.font = `bold ${Math.max(14, canvas.width / 35)}px sans-serif`;

    for (const detection of detections) {
        const { x, y, width, height } = detection.bbox;
        const left = x * canvas.width;
        const top = y * canvas.height;
        const boxWidth = width * canvas.width;
        const boxHeight = height * canvas.height;
        const color = detection.distance.zone === "close" ? "#e29a32" : "#70e1a7";
        context.strokeStyle = color;
        context.fillStyle = color;
        context.strokeRect(left, top, boxWidth, boxHeight);
        const distSuffix = detection.distance.distanceCm ? ` · ${detection.distance.distanceCm} cm` : "";
        const caption = `${formatCurrency(detection.value)} · ${Math.round(detection.score * 100)}%${distSuffix}`;
        const captionWidth = context.measureText(caption).width + 12;
        context.fillRect(left, Math.max(0, top - 26), captionWidth, 24);
        context.fillStyle = "#10261d";
        context.fillText(caption, left + 6, Math.max(17, top - 9));
    }
}

function pickPrimaryDetection(detections) {
    return [...detections].sort((a, b) => (b.bbox.width * b.bbox.height) - (a.bbox.width * a.bbox.height))[0];
}

function buildAnnouncement(detections, primary, total) {
    if (primary.distance.zone === "close") {
        return {
            priority: "critical",
            message: `${primary.type === "billete" ? "Billete" : "Moneda"} de ${formatCurrency(primary.value)} muy cerca. Aleja un poco la cámara.`,
            haptic: [140, 60, 140]
        };
    }

    const distPhrase = primary.distance.distanceCm
        ? (primary.distance.zone === "far"
            ? `, lejos a ${primary.distance.distanceCm} centímetros`
            : `, a ${primary.distance.distanceCm} centímetros`)
        : "";

    if (announcementMode === "total") {
        const countLabel = detections.length === 1 ? "1 pieza" : `${detections.length} piezas`;
        return {
            priority: "high",
            message: `Total detectado: ${formatCurrency(total)} en ${countLabel}.`,
            haptic: [80]
        };
    }

    return {
        priority: "high",
        message: `${primary.type === "billete" ? "Billete" : "Moneda"} de ${formatCurrency(primary.value)}${distPhrase}.`,
        haptic: [80]
    };
}

function announceDetections(rawDetections, meta = {}) {
    const now = Date.now();
    if (Number.isFinite(meta.inferenceMs)) {
        latencyReadout.textContent = `Inferencia: ${meta.inferenceMs} ms`;
    }

    const isLiveFrame = Number.isFinite(meta.inferenceMs);
    const detections = (Array.isArray(rawDetections) ? rawDetections : [])
        .map(normalizeDetection)
        .filter(Boolean);

    if (!detections.length) {
        if (isLiveFrame && lastDetections.length && (now - lastValidDetectionAt) < EMPTY_GRACE_MS) {
            return;
        }
        clearDetections();
        return;
    }

    lastValidDetectionAt = now;
    lastDetections = detections;
    drawDetections(detections);

    const total = detections.reduce((sum, item) => sum + item.value, 0);
    const primary = pickPrimaryDetection(detections);
    const signature = `${announcementMode}:${detections.map(item => item.className).sort().join("|")}`;

    resultEmpty.hidden = true;
    detectionList.hidden = false;
    detectionList.replaceChildren(...detections.map(item => {
        const row = document.createElement("div");
        row.className = "detection-item";
        const name = document.createElement("strong");
        name.textContent = `${item.type === "billete" ? "Billete" : "Moneda"} de ${formatCurrency(item.value)}`;
        const confidence = document.createElement("span");
        confidence.className = "detection-meta";
        confidence.textContent = `${Math.round(item.score * 100)}% · ${item.distance.label}`;
        row.append(name, confidence);
        return row;
    }));

    totalLabel.textContent = "Monto en escena";
    totalValue.textContent = formatCurrency(total);
    distanceReadout.textContent = `Distancia: ${primary.distance.label}`;
    calibrateButton.disabled = false;

    if (signature === candidateSignature) {
        candidateStreak += 1;
    } else {
        candidateSignature = signature;
        candidateStreak = 1;
    }

    const requiredFrames = isLiveFrame ? LIVE_PERSISTENCE_FRAMES : 1;
    if (candidateStreak < requiredFrames) return;

    const signatureChanged = signature !== lastAnnouncedSignature;
    const cooldownElapsed = (now - lastAnnouncementAt) >= REPETITION_COOLDOWN_MS;
    const criticalAlert = primary.distance.zone === "close" && cooldownElapsed;

    if (signatureChanged || cooldownElapsed || criticalAlert) {
        const announcement = buildAnnouncement(detections, primary, total);
        speak(announcement.message, { priority: announcement.priority });
        triggerHaptic(announcement.haptic);
        lastAnnouncedSignature = signature;
        lastAnnouncementAt = now;
    }
}

cameraToggle.addEventListener("click", () => cameraStream ? stopCamera() : startCamera());

document.getElementById("speech-test").addEventListener("click", () => {
    if (!voiceSupported) {
        setCameraMessage("La lectura por voz no está disponible en este navegador.", true);
        return;
    }
    const msg = window.currencyDetector?.isReady()
        ? "Prueba de audio. El asistente está listo; el detector es experimental y puede equivocarse."
        : "Prueba de audio. El asistente está listo; falta instalar el modelo de reconocimiento.";
    speak(msg, { priority: "high" });
});

document.getElementById("vibration-test").addEventListener("click", () => {
    if (!("vibrate" in navigator)) {
        setCameraMessage("Este dispositivo o navegador no admite vibración háptica.");
        return;
    }
    navigator.vibrate([120, 60, 120]);
});

calibrateButton.addEventListener("click", () => {
    if (!lastDetections.length) return;
    const primary = pickPrimaryDetection(lastDetections);
    const { width } = getFrameDimensions();
    const pixelSize = measureDetectionPixels(primary);
    if (pixelSize <= 4) return;
    const newFocalRatio = (25 * 10 * pixelSize) / (primary.realSizeMm * width);
    saveFocalRatio(newFocalRatio);
    calibrationHelp.textContent = `Distancia calibrada a 25 cm (factor ${focalRatio.toFixed(2)}).`;
    speak("Distancia calibrada a 25 centímetros.", { priority: "high" });
});

voiceEnabled.addEventListener("change", () => {
    if (voiceEnabled.checked) speak("Lectura por voz activada.", { priority: "high" });
});

vibrationEnabled.addEventListener("change", () => {
    if (vibrationEnabled.checked) {
        triggerHaptic([80]);
        speak("Vibración activada.", { priority: "low" });
    }
});

document.querySelectorAll("[data-mode]").forEach(button => {
    button.addEventListener("click", () => {
        announcementMode = button.dataset.mode;
        document.querySelectorAll("[data-mode]").forEach(option => {
            const selected = option === button;
            option.classList.toggle("is-selected", selected);
            option.setAttribute("aria-pressed", String(selected));
        });
        const helpText = announcementMode === "total"
            ? "Anunciará la suma de las denominaciones detectadas en la escena."
            : "Anunciará el objeto detectado con mayor presencia en la imagen.";
        modeHelp.textContent = helpText;
        lastAnnouncedSignature = "";
        speak(announcementMode === "total" ? "Modo suma total." : "Modo lectura individual.", { priority: "high" });
    });
});

window.addEventListener("online", updateNetworkState);
window.addEventListener("offline", updateNetworkState);
window.addEventListener("beforeunload", stopCamera);

if ("serviceWorker" in navigator && location.protocol !== "file:") {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./service-worker.js").catch(error => {
            console.error("No se pudo registrar el modo sin conexión:", error);
            offlineState.textContent = "No se pudo activar el modo sin conexión.";
        });
    });
}

window.publishCurrencyDetections = announceDetections;
updateNetworkState();
clearDetections();
if (!voiceSupported) voiceEnabled.checked = false;
if (loadFocalRatio() !== DEFAULT_FOCAL_RATIO) {
    calibrationHelp.textContent = `Calibración guardada activa (factor ${focalRatio.toFixed(2)}).`;
}
window.currencyDetector?.init(applyDetectorStatus);
