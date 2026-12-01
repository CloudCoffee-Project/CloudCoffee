import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { formatClpAmount, formatSantiagoDateTime } from '../../services/cafeteriaSales';
import {
  type CashierOrderMutationResult,
  type ClassifiedCashierOperationError,
  type OrderActionIntent,
  classifyCashierOperationError,
  confirmOrderDelivery,
  resolveOrderActionIntent,
} from '../../services/cashierOperations';
import { formatOrderStatus, type OrderRealtimeEvent } from '../../services/cashierOrders';
import {
  type ClassifiedCameraError,
  type ClassifiedPickupValidationError,
  classifyCameraError,
  classifyPickupValidationError,
  createQrBarcodeDetector,
  normalizeOpaquePickupCode,
  type PickupValidationResponse,
  type QrBarcodeDetector,
  requestBackCameraStream,
  stopMediaStream,
  validatePickupCode,
} from '../../services/pickupValidation';
import './PickupValidationPanel.css';

export interface PickupValidationPanelProps {
  cafeteriaId: string;
  headingLevel?: 'h1' | 'h2';
  scanIntervalMs?: number;
  latestOrderEvent?: OrderRealtimeEvent | null;
  onValidated?: (result: PickupValidationResponse, opaqueCode: string) => void;
  onOrderDelivered?: (mutation: CashierOrderMutationResult) => void;
  onRefreshRequired?: (reason: string) => void;
  onAccessRevoked?: (message: string) => void;
}

type CameraPhase = 'idle' | 'starting' | 'scanning' | 'error';

export function PickupValidationPanel({
  cafeteriaId,
  headingLevel = 'h2',
  scanIntervalMs = 250,
  latestOrderEvent = null,
  onValidated,
  onOrderDelivered,
  onRefreshRequired,
  onAccessRevoked,
}: PickupValidationPanelProps) {
  const [manualCode, setManualCode] = useState<string>('');
  const [validating, setValidating] = useState<boolean>(false);
  const [delivering, setDelivering] = useState<boolean>(false);
  const [cameraPhase, setCameraPhase] = useState<CameraPhase>('idle');
  const [cameraError, setCameraError] = useState<ClassifiedCameraError | null>(null);
  const [validationError, setValidationError] = useState<ClassifiedPickupValidationError | null>(
    null,
  );
  const [deliveryError, setDeliveryError] = useState<ClassifiedCashierOperationError | null>(null);
  const [result, setResult] = useState<PickupValidationResponse | null>(null);
  const [deliveredResult, setDeliveredResult] = useState<CashierOrderMutationResult | null>(null);
  const [accessRevoked, setAccessRevoked] = useState<boolean>(false);

  const inFlightRef = useRef<boolean>(false);
  const deliveringRef = useRef<boolean>(false);
  const detectingFrameRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const cameraSessionRef = useRef<number>(0);
  const streamRef = useRef<MediaStream | null>(null);
  const detectorRef = useRef<QrBarcodeDetector | null>(null);
  const scanTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastSubmittedCodeRef = useRef<string>('');
  const validatedCodeRef = useRef<string>('');
  const deliveryIntentRef = useRef<OrderActionIntent | null>(null);
  const lastHandledEventRef = useRef<OrderRealtimeEvent | null>(null);

  const clearScanTimer = useCallback(() => {
    if (scanTimerRef.current !== null) {
      clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
  }, []);

  const stopCamera = useCallback(
    (nextPhase: CameraPhase = 'idle') => {
      cameraSessionRef.current += 1;
      clearScanTimer();
      detectingFrameRef.current = false;
      detectorRef.current = null;
      if (streamRef.current) {
        stopMediaStream(streamRef.current);
        streamRef.current = null;
      }
      if (videoRef.current) {
        try {
          videoRef.current.srcObject = null;
        } catch {
          // Ignorar si el elemento ya fue desmontado
        }
      }
      if (mountedRef.current) {
        setCameraPhase(nextPhase);
      }
    },
    [clearScanTimer],
  );

  // Limpieza segura al desmontar el componente
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cameraSessionRef.current += 1;
      clearScanTimer();
      if (streamRef.current) {
        stopMediaStream(streamRef.current);
        streamRef.current = null;
      }
      abortControllerRef.current?.abort();
      inFlightRef.current = false;
      deliveringRef.current = false;
      validatedCodeRef.current = '';
      deliveryIntentRef.current = null;
    };
  }, [clearScanTimer]);

  // Reiniciar estado si cambia la cafetería asignada
  useEffect(() => {
    stopCamera('idle');
    abortControllerRef.current?.abort();
    inFlightRef.current = false;
    deliveringRef.current = false;
    lastSubmittedCodeRef.current = '';
    validatedCodeRef.current = '';
    deliveryIntentRef.current = null;
    setValidating(false);
    setDelivering(false);
    setManualCode('');
    setCameraError(null);
    setValidationError(null);
    setDeliveryError(null);
    setResult(null);
    setDeliveredResult(null);
    setAccessRevoked(false);
  }, [cafeteriaId, stopCamera]);

  const submitValidation = useCallback(
    async (rawCode: string) => {
      if (inFlightRef.current || deliveringRef.current || accessRevoked) {
        return;
      }

      stopCamera('idle');
      const normalized = normalizeOpaquePickupCode(rawCode);
      lastSubmittedCodeRef.current = normalized;
      validatedCodeRef.current = '';
      deliveryIntentRef.current = null;

      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightRef.current = true;
      setValidating(true);
      setValidationError(null);
      setDeliveryError(null);
      setDeliveredResult(null);

      try {
        const response = await validatePickupCode(normalized, controller.signal);
        if (!mountedRef.current || controller.signal.aborted) {
          return;
        }
        validatedCodeRef.current = normalized;
        setResult(response);
        setValidationError(null);
        onValidated?.(response, normalized);
      } catch (error: unknown) {
        if (!mountedRef.current || controller.signal.aborted) {
          return;
        }
        const classified = classifyPickupValidationError(error);
        setResult(null);
        setValidationError(classified);

        if (classified.kind === 'forbidden') {
          setAccessRevoked(true);
          stopCamera('idle');
          onAccessRevoked?.(classified.message);
        } else if (
          classified.kind === 'already_used' ||
          classified.kind === 'expired' ||
          classified.kind === 'not_ready_or_unpaid' ||
          classified.kind === 'other_cafeteria_or_not_found'
        ) {
          onRefreshRequired?.(classified.message);
        }
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        inFlightRef.current = false;
        if (mountedRef.current) {
          setValidating(false);
        }
      }
    },
    [accessRevoked, stopCamera, onValidated, onRefreshRequired, onAccessRevoked],
  );

  // Invalidar confirmación pendiente si llega un evento en tiempo real que cambia el estado de la orden validada
  useEffect(() => {
    if (!latestOrderEvent || latestOrderEvent === lastHandledEventRef.current) {
      return;
    }
    lastHandledEventRef.current = latestOrderEvent;

    if (
      !result ||
      deliveredResult ||
      latestOrderEvent.payload.ordenId !== result.orden.ordenId ||
      latestOrderEvent.payload.estado === 'listo_para_retiro'
    ) {
      return;
    }

    const message = `La orden ${result.orden.codigoOrden} cambió a ${formatOrderStatus(latestOrderEvent.payload.estado)} de forma concurrente. La confirmación pendiente fue invalidada.`;
    validatedCodeRef.current = '';
    deliveryIntentRef.current = null;
    setResult(null);
    setDeliveryError({
      kind: 'invalid_state',
      code: 'ESTADO_INVALIDO',
      status: 409,
      message,
      shouldInvalidateSession: false,
      shouldRefreshOrders: true,
      shouldResetDeliveryIntent: true,
      shouldClearValidation: true,
      retryableSameKey: false,
    });
    onRefreshRequired?.(message);
  }, [latestOrderEvent, result, deliveredResult, onRefreshRequired]);

  const executeDelivery = useCallback(async () => {
    if (
      deliveringRef.current ||
      inFlightRef.current ||
      accessRevoked ||
      !result ||
      deliveredResult
    ) {
      return;
    }

    const codeForDelivery = validatedCodeRef.current;
    if (
      !codeForDelivery ||
      result.orden.estado !== 'listo_para_retiro' ||
      result.orden.cafeteriaId !== cafeteriaId
    ) {
      return;
    }

    const payloadDigest = `deliver:${result.orden.ordenId}:${codeForDelivery}`;
    const intent = resolveOrderActionIntent(deliveryIntentRef.current, payloadDigest);
    deliveryIntentRef.current = intent;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    deliveringRef.current = true;
    setDelivering(true);
    setDeliveryError(null);

    try {
      const mutation = await confirmOrderDelivery(result.orden.ordenId, codeForDelivery, {
        idempotencyKey: intent.idempotencyKey,
        signal: controller.signal,
      });

      if (!mountedRef.current || controller.signal.aborted) {
        return;
      }

      validatedCodeRef.current = '';
      deliveryIntentRef.current = null;
      setDeliveredResult(mutation);
      setResult((prev) => (prev ? { ...prev, orden: mutation.order } : prev));
      setDeliveryError(null);
      onOrderDelivered?.(mutation);
    } catch (error: unknown) {
      if (!mountedRef.current || controller.signal.aborted) {
        return;
      }

      const classified = classifyCashierOperationError(error, 'deliver');
      setDeliveryError(classified);

      if (classified.shouldResetDeliveryIntent) {
        deliveryIntentRef.current = null;
      }

      if (classified.shouldClearValidation) {
        validatedCodeRef.current = '';
        setResult(null);
        setDeliveredResult(null);
      }

      if (classified.shouldInvalidateSession) {
        validatedCodeRef.current = '';
        deliveryIntentRef.current = null;
        setResult(null);
        setDeliveredResult(null);
        setAccessRevoked(true);
        stopCamera('idle');
        onAccessRevoked?.(classified.message);
      } else if (classified.shouldRefreshOrders) {
        onRefreshRequired?.(classified.message);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      deliveringRef.current = false;
      if (mountedRef.current) {
        setDelivering(false);
      }
    }
  }, [
    accessRevoked,
    cafeteriaId,
    deliveredResult,
    onAccessRevoked,
    onOrderDelivered,
    onRefreshRequired,
    result,
    stopCamera,
  ]);

  // Vincular stream al elemento <video> y ejecutar lectura periódica mientras la cámara escanea
  useEffect(() => {
    if (cameraPhase !== 'scanning') {
      clearScanTimer();
      return;
    }

    const videoEl = videoRef.current;
    const stream = streamRef.current;
    const detector = detectorRef.current;

    if (!videoEl || !stream || !detector) {
      return;
    }

    try {
      videoEl.srcObject = stream;
      const playPromise = videoEl.play?.();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // Algunos navegadores o entornos de prueba resuelven reproducción automáticamente
        });
      }
    } catch {
      // Ignorar si el entorno no implementa srcObject/play
    }

    const activeSession = cameraSessionRef.current;
    clearScanTimer();
    scanTimerRef.current = setInterval(() => {
      if (
        !mountedRef.current ||
        inFlightRef.current ||
        deliveringRef.current ||
        detectingFrameRef.current ||
        cameraSessionRef.current !== activeSession ||
        !videoRef.current ||
        !detectorRef.current
      ) {
        return;
      }

      detectingFrameRef.current = true;
      detectorRef.current
        .detect(videoRef.current)
        .then((barcodes) => {
          if (
            !mountedRef.current ||
            inFlightRef.current ||
            deliveringRef.current ||
            cameraSessionRef.current !== activeSession
          ) {
            return;
          }
          const matched = barcodes.find(
            (barcode) =>
              typeof barcode.rawValue === 'string' &&
              normalizeOpaquePickupCode(barcode.rawValue).length > 0,
          );
          if (matched && typeof matched.rawValue === 'string') {
            stopCamera('idle');
            void submitValidation(matched.rawValue);
          }
        })
        .catch(() => {
          // Ignorar fallos puntuales de lectura de cuadro y esperar el siguiente intervalo
        })
        .finally(() => {
          detectingFrameRef.current = false;
        });
    }, scanIntervalMs);

    return () => {
      clearScanTimer();
    };
  }, [cameraPhase, scanIntervalMs, clearScanTimer, stopCamera, submitValidation]);

  const handleStartCamera = async () => {
    if (
      inFlightRef.current ||
      deliveringRef.current ||
      accessRevoked ||
      cameraPhase === 'starting' ||
      cameraPhase === 'scanning'
    ) {
      return;
    }

    const sessionId = cameraSessionRef.current + 1;
    cameraSessionRef.current = sessionId;
    setCameraError(null);
    setValidationError(null);
    setCameraPhase('starting');

    const devices = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (!devices || typeof devices.getUserMedia !== 'function') {
      if (!mountedRef.current || cameraSessionRef.current !== sessionId) {
        return;
      }
      const err = new Error('Este navegador o dispositivo no dispone de acceso a cámara.');
      err.name = 'NotFoundError';
      setCameraError(classifyCameraError(err));
      setCameraPhase('error');
      return;
    }

    const detector = await createQrBarcodeDetector();
    if (!mountedRef.current || cameraSessionRef.current !== sessionId) {
      return;
    }

    if (!detector) {
      setCameraError({
        kind: 'detector_unsupported',
        title: 'Lector QR no compatible en este navegador',
        message:
          'Tu navegador no soporta lectura automática de QR desde cámara. Usa el ingreso manual del token opaco.',
        canRetry: false,
      });
      setCameraPhase('error');
      return;
    }

    try {
      const stream = await requestBackCameraStream(devices);
      if (!mountedRef.current || cameraSessionRef.current !== sessionId) {
        stopMediaStream(stream);
        return;
      }
      streamRef.current = stream;
      detectorRef.current = detector;
      setCameraPhase('scanning');
    } catch (error: unknown) {
      if (!mountedRef.current || cameraSessionRef.current !== sessionId) {
        return;
      }
      setCameraError(classifyCameraError(error));
      setCameraPhase('error');
    }
  };

  const handleManualSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlightRef.current || deliveringRef.current || accessRevoked) {
      return;
    }
    void submitValidation(manualCode);
  };

  const handleClear = () => {
    if (inFlightRef.current || deliveringRef.current) {
      return;
    }
    lastSubmittedCodeRef.current = '';
    validatedCodeRef.current = '';
    deliveryIntentRef.current = null;
    setManualCode('');
    setResult(null);
    setDeliveredResult(null);
    setValidationError(null);
    setDeliveryError(null);
  };

  const handleRetryValidation = () => {
    if (inFlightRef.current || deliveringRef.current || accessRevoked) {
      return;
    }
    const codeToRetry = lastSubmittedCodeRef.current || manualCode;
    void submitValidation(codeToRetry);
  };

  const HeadingTag = headingLevel;
  const isCameraActive = cameraPhase === 'starting' || cameraPhase === 'scanning';
  const isBusy = validating || delivering;
  const canConfirmDelivery =
    result !== null &&
    !deliveredResult &&
    result.orden.estado === 'listo_para_retiro' &&
    result.orden.cafeteriaId === cafeteriaId &&
    !accessRevoked;

  return (
    <section className="pickup-validation-card" aria-labelledby="pickup-validation-heading">
      <div className="pickup-validation-header">
        <div>
          <HeadingTag id="pickup-validation-heading">Validación de retiro por QR o código</HeadingTag>
          <p className="pickup-validation-subtitle">
            Escanea el QR del cliente o ingresa el token opaco para verificar en el servidor que la
            orden corresponde a tu cafetería y confirmar la entrega.
          </p>
        </div>
      </div>

      {accessRevoked ? (
        <div className="pickup-alert pickup-alert--error" role="alert">
          <strong>
            {validationError?.title ??
              (deliveryError ? 'Acceso o asignación no autorizada' : 'Acceso no autorizado')}
          </strong>
          <p>
            {validationError?.message ??
              deliveryError?.message ??
              'Tu sesión o asignación de cafetería no permite validar códigos de retiro.'}
          </p>
        </div>
      ) : (
        <>
          <div className="pickup-validation-controls">
            <div className="pickup-camera-box">
              <h3>Escáner por cámara</h3>
              <div className="pickup-camera-actions">
                {isCameraActive ? (
                  <button
                    type="button"
                    className="pickup-btn-secondary"
                    disabled={isBusy}
                    onClick={() => stopCamera('idle')}
                  >
                    Detener cámara
                  </button>
                ) : (
                  <button
                    type="button"
                    className="pickup-btn-primary"
                    disabled={isBusy}
                    onClick={() => void handleStartCamera()}
                  >
                    Activar cámara QR
                  </button>
                )}
              </div>

              {isCameraActive && (
                <div className="pickup-camera-viewport">
                  <video
                    ref={videoRef}
                    className="pickup-camera-video"
                    aria-label="Vista previa de cámara para escanear QR"
                    playsInline
                    muted
                    autoPlay
                  />
                </div>
              )}

              {cameraPhase === 'starting' && (
                <p className="pickup-camera-status" role="status" aria-live="polite">
                  Solicitando acceso a la cámara…
                </p>
              )}

              {cameraPhase === 'scanning' && (
                <p className="pickup-camera-status" role="status" aria-live="polite">
                  Cámara activa. Apunta al código QR de retiro del cliente…
                </p>
              )}

              {cameraError && (
                <div className="pickup-alert pickup-alert--warning" role="alert">
                  <strong>{cameraError.title}</strong>
                  <p>{cameraError.message}</p>
                  {cameraError.canRetry && (
                    <div>
                      <button
                        type="button"
                        className="pickup-btn-secondary"
                        disabled={isBusy}
                        onClick={() => void handleStartCamera()}
                      >
                        Reintentar cámara
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="pickup-manual-box">
              <h3>Ingreso manual de token</h3>
              <form className="pickup-manual-form" onSubmit={handleManualSubmit} noValidate>
                <div className="pickup-manual-field">
                  <label htmlFor="pickup-manual-code">Código de retiro (token opaco)</label>
                  <input
                    id="pickup-manual-code"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Pega o escribe el token opaco de 43 caracteres"
                    disabled={isBusy}
                    value={manualCode}
                    onChange={(event) => {
                      setManualCode(event.target.value);
                      if (validationError?.kind === 'empty_code') {
                        setValidationError(null);
                      }
                    }}
                  />
                </div>

                <div className="pickup-manual-actions">
                  <button type="submit" className="pickup-btn-primary" disabled={isBusy}>
                    {validating ? 'Validando código…' : 'Validar código'}
                  </button>
                  {(manualCode || result || deliveredResult || validationError || deliveryError) && (
                    <button
                      type="button"
                      className="pickup-btn-secondary"
                      disabled={isBusy}
                      onClick={handleClear}
                    >
                      Limpiar
                    </button>
                  )}
                </div>
              </form>
            </div>
          </div>

          {validating && (
            <p className="pickup-camera-status" role="status" aria-live="polite">
              Consultando validación autenticada con el servidor…
            </p>
          )}

          {delivering && (
            <p className="pickup-camera-status" role="status" aria-live="polite">
              Confirmando entrega del pedido con el servidor…
            </p>
          )}

          {validationError && (
            <div className="pickup-alert pickup-alert--error" role="alert">
              <strong>{validationError.title}</strong>
              <p>{validationError.message}</p>
              {validationError.retryable && (
                <div>
                  <button
                    type="button"
                    className="pickup-btn-secondary"
                    disabled={isBusy}
                    onClick={handleRetryValidation}
                  >
                    Reintentar validación
                  </button>
                </div>
              )}
            </div>
          )}

          {deliveryError && (
            <div className="pickup-alert pickup-alert--error" role="alert">
              <strong>No se pudo confirmar la entrega</strong>
              <p>{deliveryError.message}</p>
              {deliveryError.retryableSameKey && canConfirmDelivery && (
                <div>
                  <button
                    type="button"
                    className="pickup-btn-secondary"
                    disabled={isBusy}
                    onClick={() => void executeDelivery()}
                  >
                    Reintentar confirmar entrega
                  </button>
                </div>
              )}
            </div>
          )}

          {result && (
            <article
              className="pickup-result-card"
              aria-label={`Resultado de validación para ${result.orden.codigoOrden}`}
            >
              <div className="pickup-result-header">
                <div>
                  <div className="pickup-result-badges">
                    <span className={deliveredResult ? 'pickup-delivered-badge' : 'pickup-valid-badge'}>
                      {deliveredResult ? 'Entrega confirmada' : 'Código válido'}
                    </span>
                    <span className="pickup-status-badge">
                      {formatOrderStatus(result.orden.estado)}
                    </span>
                  </div>
                  <h3 style={{ margin: '0.5rem 0 0.2rem' }}>Orden {result.orden.codigoOrden}</h3>
                  <p className="pickup-validation-subtitle" style={{ margin: 0 }}>
                    {result.orden.cafeteriaNombre} ·{' '}
                    {deliveredResult ? (
                      <>
                        Entregada:{' '}
                        <strong>
                          {deliveredResult.order.entregadoAt
                            ? formatSantiagoDateTime(deliveredResult.order.entregadoAt)
                            : formatSantiagoDateTime(deliveredResult.order.actualizadoAt)}
                        </strong>
                      </>
                    ) : (
                      <>
                        Vigente hasta: <strong>{formatSantiagoDateTime(result.expiraAt)}</strong>
                      </>
                    )}
                  </p>
                </div>

                <button
                  type="button"
                  className="pickup-btn-secondary"
                  disabled={isBusy}
                  onClick={handleClear}
                >
                  Validar otro código
                </button>
              </div>

              {deliveredResult ? (
                <p className="pickup-delivery-notice" role="status">
                  {deliveredResult.replayed
                    ? 'Confirmación idempotente recuperada del servidor sin duplicar la entrega.'
                    : 'Entrega registrada correctamente en el servidor. El código de retiro quedó utilizado.'}
                </p>
              ) : (
                <p className="pickup-readonly-notice" role="status">
                  Solo validación de lectura: esta consulta no registra ni confirma la entrega.
                </p>
              )}

              <ul
                className="pickup-result-items"
                aria-label={`Productos validados de ${result.orden.codigoOrden}`}
              >
                {result.orden.items.map((item) => (
                  <li key={item.ordenItemId} className="pickup-result-item">
                    <span>
                      <strong>{item.cantidad}x</strong> {item.productoNombre}
                    </span>
                    <span>{formatClpAmount(item.subtotal)}</span>
                  </li>
                ))}
              </ul>

              <div className="pickup-result-footer">
                <div>
                  <span>Total verificado </span>
                  <strong>{formatClpAmount(result.orden.montoTotal)}</strong>
                </div>

                {canConfirmDelivery && (
                  <div className="pickup-delivery-actions">
                    <button
                      type="button"
                      className="pickup-btn-primary"
                      disabled={isBusy}
                      onClick={() => void executeDelivery()}
                    >
                      {delivering ? 'Confirmando entrega…' : 'Confirmar entrega'}
                    </button>
                  </div>
                )}
              </div>
            </article>
          )}
        </>
      )}
    </section>
  );
}
