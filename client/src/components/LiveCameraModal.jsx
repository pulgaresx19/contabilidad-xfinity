import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  X, Camera, Zap, ZapOff, RefreshCw, Check,
  AlertCircle, MapPin, Clock, Upload, Grid, Loader2
} from 'lucide-react';
import {
  buildWatermarkLines,
  drawWatermarkOnCanvas,
  getPhysicalAddressFromLocation
} from '../utils/watermark';
import {
  PHOTO_STEPS,
  isStepCompleted,
  getNextPendingStep
} from '../utils/photoSteps';

export default function LiveCameraModal({
  isOpen,
  onClose,
  order,
  initialCategory = 'Casa',
  onPhotoSaved,
  autoAdvance = true,
  onAutoAdvanceToggle,
  workPhotosCount = 0,
  existingPhotos = [],
  onCategoryChange
}) {
  const [category, setCategory] = useState(initialCategory);
  const [localTakenCategories, setLocalTakenCategories] = useState(() => new Set());
  const [stream, setStream] = useState(null);
  const [facingMode, setFacingMode] = useState('environment'); // 'environment' (trasera) o 'user' (frontal)
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);
  const [hasTorch, setHasTorch] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [flashActive, setFlashActive] = useState(false);
  const [toastMessage, setToastMessage] = useState(null);
  const [cameraError, setCameraError] = useState(null);
  const [pendingRetryPhoto, setPendingRetryPhoto] = useState(null);
  const [isVideoReady, setIsVideoReady] = useState(false);

  // Reloj en tiempo real (se actualiza cada 500ms para mostrar segundero en vivo)
  const [currentTime, setCurrentTime] = useState(() => new Date());

  // GPS en tiempo real
  const [gpsFix, setGpsFix] = useState(null);
  const [gpsStatus, setGpsStatus] = useState('searching'); // 'searching', 'locked', 'error'
  const [gpsError, setGpsError] = useState(null);

  // Dirección física geocodificada en tiempo real
  const [physicalAddress, setPhysicalAddress] = useState(null);
  const lastGeocodedCoordsRef = useRef(null);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const facingModeRef = useRef(facingMode);
  facingModeRef.current = facingMode;

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const watchIdRef = useRef(null);
  const isGeocodingRef = useRef(false);
  const isStartingStreamRef = useRef(false);
  const resumeTimerRef = useRef(null);
  const fallbackInputRef = useRef(null);
  const stepRefs = useRef({});
  const stepsContainerRef = useRef(null);

  // Sincronizar y deducir categoría inicial inteligente al abrir
  useEffect(() => {
    if (isOpen) {
      setLocalTakenCategories(new Set());
      setCameraError(null);
      setToastMessage(null);

      if (initialCategory === 'Constancia No Realizado') {
        setCategory('Constancia No Realizado');
        if (onCategoryChange) onCategoryChange('Constancia No Realizado');
      } else {
        const currentPhotos = existingPhotos && existingPhotos.length > 0 
          ? existingPhotos 
          : (order?.photos || []);
        
        let chosen = initialCategory || 'Casa';
        // Si autoAdvance está activo y la categoría inicial ya está tomada, deducir la siguiente pendiente
        if (autoAdvance && isStepCompleted(chosen, currentPhotos)) {
          chosen = getNextPendingStep(currentPhotos, chosen);
        }
        setCategory(chosen);
        if (onCategoryChange) onCategoryChange(chosen);
      }
    }
  }, [isOpen]);

  // Desplazamiento automático suave (auto-scroll) para centrar el paso activo en la barra superior
  useEffect(() => {
    if (!isOpen || category === 'Constancia No Realizado') return;
    const targetEl = stepRefs.current[category];
    if (targetEl) {
      const timer = setTimeout(() => {
        try {
          targetEl.scrollIntoView({
            behavior: 'smooth',
            inline: 'center',
            block: 'nearest'
          });
        } catch (e) {
          targetEl.scrollIntoView(false);
        }
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [category, isOpen]);

  // Helper para verificar si un paso ya tiene evidencia fotográfica
  const isStepTaken = useCallback((stepId) => {
    if (localTakenCategories.has(stepId)) return true;
    const currentPhotos = existingPhotos && existingPhotos.length > 0 
      ? existingPhotos 
      : (order?.photos || []);
    return isStepCompleted(stepId, currentPhotos);
  }, [localTakenCategories, existingPhotos, order?.photos]);

  const handleSelectCategory = (stepId) => {
    setCategory(stepId);
    if (onCategoryChange) onCategoryChange(stepId);
  };

  // 1. Reloj en tiempo real continuo (1s para reducir carga de renderizado en móvil)
  useEffect(() => {
    if (!isOpen) return;
    const interval = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);
    return () => clearInterval(interval);
  }, [isOpen]);

  // 2. Seguimiento continuo de GPS con watchPosition de alta precisión (sin reiniciarse cada 25m)
  useEffect(() => {
    if (!isOpen) return;

    if (!('geolocation' in navigator)) {
      setGpsStatus('error');
      setGpsError('GPS no soportado en este navegador');
      return;
    }

    setGpsStatus('searching');

    const handlePos = (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      const fix = {
        lat: latitude,
        lng: longitude,
        accuracy: accuracy,
        timestamp: pos.timestamp || Date.now()
      };
      setGpsFix(fix);
      setGpsStatus('locked');
      setGpsError(null);

      // Si nos hemos movido más de ~25m o es la primera fijación, geocodificar dirección física en tiempo real
      if (!isGeocodingRef.current) {
        const last = lastGeocodedCoordsRef.current;
        const needsGeocode = !last || (
          Math.hypot(latitude - last.lat, longitude - last.lng) > 0.00025
        );

        if (needsGeocode) {
          isGeocodingRef.current = true;
          getPhysicalAddressFromLocation(latitude, longitude)
            .then((addr) => {
              if (addr && isOpenRef.current) {
                setPhysicalAddress(addr);
                lastGeocodedCoordsRef.current = { lat: latitude, lng: longitude };
              }
            })
            .catch(() => {})
            .finally(() => {
              isGeocodingRef.current = false;
            });
        }
      }
    };

    const handleErr = (err) => {
      console.warn('GPS watch error:', err);
      // No marcar como error si ya teníamos una posición previa válida
      setGpsFix((prev) => {
        if (!prev) {
          setGpsStatus('error');
          setGpsError(err.message || 'Sin señal GPS');
        }
        return prev;
      });
    };

    try {
      watchIdRef.current = navigator.geolocation.watchPosition(handlePos, handleErr, {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 10000
      });
    } catch (e) {
      setGpsStatus('error');
      setGpsError(e.message);
    }

    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [isOpen]);

  // 3. Iniciar Stream de Cámara (getUserMedia)
  const startCameraStream = useCallback(async (facing) => {
    if (isStartingStreamRef.current) return;
    isStartingStreamRef.current = true;
    setIsVideoReady(false);

    try {
      // Detener stream anterior si existe
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setStream(null);
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError('unsupported');
        return;
      }

      setCameraError(null);

      // Detección de múltiples cámaras
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = devices.filter((d) => d.kind === 'videoinput');
        setHasMultipleCameras(videoDevices.length > 1);
      } catch (e) {}

      // Intentar abrir cámara con máxima resolución ideal
      const constraintsAttempts = [
        {
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1920, min: 1280 },
            height: { ideal: 1080, min: 720 }
          },
          audio: false
        },
        {
          video: { facingMode: facing },
          audio: false
        },
        {
          video: true,
          audio: false
        }
      ];

      let activeStream = null;
      let lastErr = null;

      for (const constraints of constraintsAttempts) {
        try {
          activeStream = await navigator.mediaDevices.getUserMedia(constraints);
          if (activeStream) break;
        } catch (err) {
          lastErr = err;
        }
      }

      if (!activeStream) {
        console.warn('Could not acquire camera stream:', lastErr);
        if (isOpenRef.current) {
          setCameraError(lastErr?.name === 'NotAllowedError' ? 'permission_denied' : 'generic_error');
        }
        return;
      }

      // Si el modal se cerró mientras se concedía la cámara, apagar el hardware de inmediato para evitar fugas
      if (!isOpenRef.current) {
        activeStream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = activeStream;
      setStream(activeStream);

      // Verificar soporte de linterna / flash y auto-recuperación si iOS mata el stream
      try {
        const track = activeStream.getVideoTracks()[0];
        if (track) {
          track.onended = () => {
            if (isOpenRef.current && document.visibilityState === 'visible') {
              if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
              resumeTimerRef.current = setTimeout(() => {
                if (isOpenRef.current && document.visibilityState === 'visible') {
                  startCameraStream(facingModeRef.current);
                }
              }, 350);
            }
          };
        }
        const capabilities = track?.getCapabilities ? track.getCapabilities() : {};
        setHasTorch(Boolean(capabilities.torch));
      } catch (e) {
        setHasTorch(false);
      }

      if (videoRef.current) {
        videoRef.current.srcObject = activeStream;
        videoRef.current.play().catch(() => {});
      }
    } finally {
      isStartingStreamRef.current = false;
    }
  }, []);

  // Iniciar/detener cámara según apertura del modal y reanudar si iOS la cerró en segundo plano
  useEffect(() => {
    if (isOpen) {
      setPendingRetryPhoto(null);
      setIsVideoReady(false);
      startCameraStream(facingMode);
    } else {
      if (resumeTimerRef.current) {
        clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setStream(null);
      }
      setTorchOn(false);
      setPendingRetryPhoto(null);
      setIsVideoReady(false);
    }

    const handleResumeCamera = () => {
      if (!isOpenRef.current) return;
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      const currentTrack = streamRef.current?.getVideoTracks?.()[0];
      const videoEl = videoRef.current;
      const needsRestart =
        !currentTrack ||
        currentTrack.readyState !== 'live' ||
        currentTrack.muted ||
        !videoEl ||
        videoEl.videoWidth === 0;

      if (needsRestart) {
        if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
        // Esperar brevemente a que iOS libere el hardware tras volver de segundo plano para recuperar HD
        resumeTimerRef.current = setTimeout(() => {
          if (isOpenRef.current && (!document.visibilityState || document.visibilityState === 'visible')) {
            startCameraStream(facingModeRef.current);
          }
        }, 280);
      } else if (videoEl.paused) {
        videoEl.play().catch(() => {});
      }
    };

    if (isOpen) {
      document.addEventListener('visibilitychange', handleResumeCamera);
      window.addEventListener('pageshow', handleResumeCamera);
    }

    return () => {
      document.removeEventListener('visibilitychange', handleResumeCamera);
      window.removeEventListener('pageshow', handleResumeCamera);
      if (resumeTimerRef.current) {
        clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [isOpen, facingMode, startCameraStream]);

  // Alternar linterna / flash si está disponible
  const toggleTorch = async () => {
    if (!streamRef.current || !hasTorch) return;
    try {
      const track = streamRef.current.getVideoTracks()[0];
      const nextTorch = !torchOn;
      await track.applyConstraints({
        advanced: [{ torch: nextTorch }]
      });
      setTorchOn(nextTorch);
    } catch (e) {
      console.warn('Error toggling torch:', e);
    }
  };

  // Alternar cámara frontal/trasera
  const toggleFacingMode = () => {
    const nextMode = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextMode);
  };

  // Construir las 6 líneas exactas del visor y de la estampa
  const hudLines = buildWatermarkLines({
    date: currentTime,
    gps: gpsFix,
    physicalAddress: physicalAddress,
    fallbackAddress: order?.address,
    fallbackCity: order?.city,
    fallbackZip: order?.zip_code,
    fallbackLat: order?.latitude,
    fallbackLng: order?.longitude
  });

  // Tomar Foto en Alta Definición con Estampa GPS Instantánea
  const handleCapturePhoto = async () => {
    if (capturing) return;

    // Vibración háptica en teléfonos compatibles
    if (navigator.vibrate) {
      try { navigator.vibrate(40); } catch (e) {}
    }

    // Efecto visual de obturador / flash
    setFlashActive(true);
    setTimeout(() => setFlashActive(false), 150);

    setCapturing(true);

    try {
      const video = videoRef.current;
      const track = streamRef.current ? streamRef.current.getVideoTracks()[0] : null;

      // 1. SNAPSHOT INSTANTÁNEO EN MEMORIA (Inmediato en ~20ms)
      // Capturamos el fotograma actual visible directamente a un canvas en memoria
      // antes de cualquier operación asíncrona o subida de red.
      let instantSnapshot = null;
      if (video && video.videoWidth > 0 && video.videoHeight > 0 && !video.paused && !video.ended) {
        try {
          const snapCanvas = document.createElement('canvas');
          snapCanvas.width = video.videoWidth;
          snapCanvas.height = video.videoHeight;
          const sCtx = snapCanvas.getContext('2d');
          sCtx.drawImage(video, 0, 0);
          instantSnapshot = snapCanvas;
        } catch (snapErr) {
          console.warn('No se pudo congelar snapshot en memoria:', snapErr);
        }
      }

      let sourceImage = null;

      // 2. Intentar usar ImageCapture para resolución máxima nativa del sensor si está disponible y activo
      if (window.ImageCapture && track && track.readyState === 'live' && !track.muted) {
        try {
          const imageCapture = new window.ImageCapture(track);
          const rawBlob = await Promise.race([
            imageCapture.takePhoto(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('takePhoto timeout')), 1200))
          ]);
          if (rawBlob && rawBlob.size > 1000) {
            sourceImage = await new Promise((resolve, reject) => {
              const objUrl = URL.createObjectURL(rawBlob);
              const img = new Image();
              img.onload = () => resolve(img);
              img.onerror = (err) => {
                URL.revokeObjectURL(objUrl);
                reject(err);
              };
              img.src = objUrl;
            });
          }
        } catch (e) {
          // Si ImageCapture falla o el sensor interrumpe, usamos el snapshot instantáneo
          sourceImage = null;
        }
      }

      // Si no obtuvimos sourceImage de ImageCapture, usamos el instantSnapshot congelado
      const primarySource = sourceImage || instantSnapshot || video;
      if (!primarySource) {
        throw new Error('No hay fotograma de video disponible para capturar');
      }

      const rawW = sourceImage
        ? (sourceImage.naturalWidth || sourceImage.width)
        : instantSnapshot
        ? instantSnapshot.width
        : (video?.videoWidth || 1280);

      const rawH = sourceImage
        ? (sourceImage.naturalHeight || sourceImage.height)
        : instantSnapshot
        ? instantSnapshot.height
        : (video?.videoHeight || 720);

      // Limitar a máximo 1280px para evitar fotos pesadas HD (estándar ligero ~180-280 KB)
      const maxDim = 1280;
      let width = rawW;
      let height = rawH;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');

      if (sourceImage) {
        ctx.drawImage(sourceImage, 0, 0, width, height);
        URL.revokeObjectURL(sourceImage.src);
      } else if (instantSnapshot) {
        ctx.drawImage(instantSnapshot, 0, 0, width, height);
      } else if (video) {
        ctx.drawImage(video, 0, 0, width, height);
      } else {
        throw new Error('No hay fotograma disponible para capturar');
      }

      // 3. Escudo de seguridad anti-fotos negras: verificar si la imagen capturada quedó vacía
      try {
        const checkW = Math.min(width, 60);
        const checkH = Math.min(height, 60);
        const startX = Math.floor((width - checkW) / 2);
        const startY = Math.floor((height - checkH) / 2);
        const sample = ctx.getImageData(startX, startY, checkW, checkH).data;
        let brightness = 0;
        for (let i = 0; i < sample.length; i += 4) {
          brightness += sample[i] + sample[i + 1] + sample[i + 2];
        }
        if (brightness === 0 && sample.length > 0 && instantSnapshot && instantSnapshot !== sourceImage) {
          console.warn('Fotograma negro detectado; restaurando desde instantSnapshot congelado...');
          ctx.drawImage(instantSnapshot, 0, 0, width, height);
        }
      } catch (_) {}

      // 4. Estampar la marca de agua con las líneas exactas que el usuario ve en pantalla
      drawWatermarkOnCanvas(ctx, width, height, hudLines);

      // 5. Convertir a Blob JPEG optimizado (~180-280 KB)
      const stampedBlob = await new Promise((resolve) => {
        canvas.toBlob(resolve, 'image/jpeg', 0.75);
      });

      // Liberar buffers de canvas inmediatamente para evitar picos de RAM en iOS WebKit
      canvas.width = 0;
      canvas.height = 0;
      if (instantSnapshot) {
        instantSnapshot.width = 0;
        instantSnapshot.height = 0;
        instantSnapshot = null;
      }

      if (!stampedBlob) {
        throw new Error('Error al generar la imagen de evidencia');
      }

      const fileName = `evidencia-${category.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}-stamped.jpg`;
      const stampedFile = new File([stampedBlob], fileName, {
        type: 'image/jpeg',
        lastModified: Date.now()
      });

      // 6. Entregar al padre para subir a la orden (con respaldo en memoria por si falla el guardado)
      await persistCapturedFile(stampedFile, category);
    } catch (err) {
      console.error('Error al capturar evidencia:', err);
      alert('Error al capturar foto: ' + err.message);
    } finally {
      setCapturing(false);
    }
  };

  const persistCapturedFile = async (stampedFile, targetCategory) => {
    try {
      if (onPhotoSaved) {
        await onPhotoSaved(stampedFile, targetCategory);
      }
      setPendingRetryPhoto(null);

      // Toast de éxito
      setToastMessage(`✓ Foto de "${targetCategory}" guardada`);
      setTimeout(() => setToastMessage(null), 2500);

      // Auto-avanzar al siguiente paso pendiente inteligente si está habilitado
      setLocalTakenCategories((prev) => new Set([...prev, targetCategory]));
      if (autoAdvance && targetCategory !== 'Constancia No Realizado') {
        const currentPhotos = existingPhotos && existingPhotos.length > 0 ? existingPhotos : (order?.photos || []);
        const allKnownPhotos = [
          ...currentPhotos,
          ...Array.from(localTakenCategories).map(cat => ({ category: cat })),
          { category: targetCategory }
        ];
        const nextStepId = getNextPendingStep(allKnownPhotos, targetCategory);
        setCategory(nextStepId);
        if (onCategoryChange) onCategoryChange(nextStepId);
      }
    } catch (saveErr) {
      setPendingRetryPhoto({
        file: stampedFile,
        category: targetCategory,
        error: saveErr?.message || 'Error al guardar en el dispositivo'
      });
      throw saveErr;
    }
  };

  const handleRetryPendingSave = async () => {
    if (!pendingRetryPhoto || capturing) return;
    setCapturing(true);
    try {
      await persistCapturedFile(pendingRetryPhoto.file, pendingRetryPhoto.category);
    } catch (err) {
      console.error('Error al reintentar guardado:', err);
      alert('Error al reintentar guardado: ' + err.message);
    } finally {
      setCapturing(false);
    }
  };

  // Fallback para cuando el usuario usa la cámara nativa del sistema
  const handleFallbackPhoto = async (e) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setCapturing(true);
    try {
      const file = files[0];
      // Cargar imagen via ObjectURL (evita duplicar la foto original en Base64 dentro de RAM)
      const img = await new Promise((resolve, reject) => {
        const objUrl = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => {
          URL.revokeObjectURL(objUrl);
          resolve(image);
        };
        image.onerror = (err) => {
          URL.revokeObjectURL(objUrl);
          reject(err);
        };
        image.src = objUrl;
      });

      const rawW = img.naturalWidth || 1280;
      const rawH = img.naturalHeight || 720;
      const maxDim = 1280;
      let width = rawW;
      let height = rawH;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);

      drawWatermarkOnCanvas(ctx, width, height, hudLines);

      const blob = await new Promise((resolve) => {
        canvas.toBlob(resolve, 'image/jpeg', 0.75);
      });

      canvas.width = 0;
      canvas.height = 0;

      const stampedFile = new File([blob], file.name.replace(/\.[^/.]+$/, '') + '-stamped.jpg', {
        type: 'image/jpeg',
        lastModified: Date.now()
      });

      await persistCapturedFile(stampedFile, category);
    } catch (err) {
      alert('Error procesando foto: ' + err.message);
    } finally {
      setCapturing(false);
      if (fallbackInputRef.current) fallbackInputRef.current.value = '';
    }
  };

  if (!isOpen) return null;

  const modalContent = (
    <div className="fixed inset-0 z-[90] w-screen h-[100dvh] bg-black flex flex-col select-none overflow-hidden">
      {/* Input oculto para fallback a cámara del sistema o galería */}
      <input
        ref={fallbackInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFallbackPhoto}
        className="hidden"
      />

      {/* 1. Barra Superior del Visor con Protección de Notch / Safe-Area */}
      <div
        className="relative z-20 px-3 pb-3 bg-slate-950 flex items-center justify-between gap-2 shrink-0 border-b border-white/10 shadow-xl"
        style={{
          paddingTop: 'max(calc(env(safe-area-inset-top, 0px) + 22px), 2.85rem)'
        }}
      >
        <button
          type="button"
          onClick={onClose}
          disabled={capturing}
          className="w-10 h-10 rounded-full bg-slate-900 border border-white/20 text-white hover:bg-slate-800 flex items-center justify-center transition active:scale-95 cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          title={capturing ? 'Guardando foto...' : 'Cerrar cámara'}
        >
          <X className="h-5 w-5" />
        </button>

        {/* Indicador de Orden y Estado GPS */}
        <div className="flex flex-col items-center min-w-0 flex-1 px-1">
          <div className="flex items-center gap-1.5 text-xs font-bold text-white truncate max-w-full">
            <span className="text-cyan-400 font-mono shrink-0">#{order?.job_id}</span>
            <span className="text-slate-400 shrink-0">•</span>
            <span className="truncate">{order?.address}</span>
          </div>

          <div className="flex items-center gap-1.5 mt-0.5">
            {gpsStatus === 'locked' && gpsFix ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                <span>GPS ±{Math.round(gpsFix.accuracy || 0)}m</span>
              </span>
            ) : gpsStatus === 'searching' ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping"></span>
                <span>Buscando GPS...</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/30">
                <AlertCircle className="h-2.5 w-2.5" />
                <span>GPS sin señal</span>
              </span>
            )}

            <span className="text-[10px] text-slate-400 font-mono">
              {workPhotosCount} {workPhotosCount === 1 ? 'evidencia' : 'evidencias'}
            </span>
          </div>
        </div>

        {/* Botones de Control de Cámara */}
        <div className="flex items-center gap-1.5 shrink-0">
          {hasTorch && (
            <button
              type="button"
              onClick={toggleTorch}
              className={`w-10 h-10 rounded-full flex items-center justify-center transition border border-white/20 active:scale-95 cursor-pointer ${
                torchOn ? 'bg-amber-400 text-slate-950 font-bold shadow-lg shadow-amber-400/30' : 'bg-slate-900 text-white'
              }`}
              title={torchOn ? 'Apagar linterna' : 'Encender linterna'}
            >
              {torchOn ? <Zap className="h-4 w-4 fill-current" /> : <ZapOff className="h-4 w-4" />}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowGrid(!showGrid)}
            className={`w-10 h-10 rounded-full flex items-center justify-center transition border border-white/20 active:scale-95 cursor-pointer ${
              showGrid ? 'bg-cyan-500 text-slate-950 font-bold' : 'bg-slate-900 text-white'
            }`}
            title="Cuadrícula de encuadre"
          >
            <Grid className="h-4 w-4" />
          </button>

          {hasMultipleCameras && (
            <button
              type="button"
              onClick={toggleFacingMode}
              className="w-10 h-10 rounded-full bg-slate-900 border border-white/20 text-white hover:bg-slate-800 flex items-center justify-center transition active:scale-95 cursor-pointer"
              title="Cambiar de cámara"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* 2. Selector Rápido de Categoría (Superior) */}
      <div
        ref={stepsContainerRef}
        className="relative z-20 px-3 py-2 bg-slate-900 border-b border-white/10 flex items-center gap-2 overflow-x-auto scrollbar-none shrink-0 shadow-md"
      >
        {category === 'Constancia No Realizado' ? (
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-black uppercase tracking-wider text-rose-400 shrink-0">
              Modo:
            </span>
            <div className="px-3 py-1 text-xs font-black rounded-xl bg-rose-600 text-white flex items-center gap-1.5 shadow-md shadow-rose-600/30">
              <span>🚫</span>
              <span>Constancia de Obstáculo (GPS + Hora)</span>
            </div>
          </div>
        ) : (
          PHOTO_STEPS.map((step) => {
            const isSelected = category === step.id;
            const hasPhoto = isStepTaken(step.id);
            return (
              <button
                key={step.id}
                ref={(el) => { stepRefs.current[step.id] = el; }}
                type="button"
                onClick={() => handleSelectCategory(step.id)}
                className={`px-3 py-1.5 text-xs font-bold rounded-xl transition whitespace-nowrap cursor-pointer flex items-center gap-1.5 shrink-0 active:scale-95 ${
                  isSelected
                    ? 'bg-cyan-400 text-slate-950 shadow-lg shadow-cyan-400/30 font-black ring-2 ring-cyan-300'
                    : hasPhoto
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30'
                    : 'bg-white/10 text-slate-200 hover:text-white hover:bg-white/15 border border-white/10'
                }`}
                title={hasPhoto ? `${step.label} (Foto ya tomada)` : step.label}
              >
                <span className="text-sm">{step.icon}</span>
                <span>{step.short}</span>
                {hasPhoto && !isSelected && (
                  <span className="text-[10px] text-emerald-400 font-black ml-0.5">✓</span>
                )}
              </button>
            );
          })
        )}
      </div>

      {/* 3. Área Central del Visor con el Stream y HUD en Tiempo Real */}
      <div className="relative flex-1 min-h-0 w-full bg-black overflow-hidden flex items-center justify-center">
        {/* Elemento Video del Stream en Vivo */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={(e) => {
            if (e.currentTarget.videoWidth > 0) setIsVideoReady(true);
          }}
          onCanPlay={(e) => {
            if (e.currentTarget.videoWidth > 0) setIsVideoReady(true);
          }}
          onPlaying={(e) => {
            if (e.currentTarget.videoWidth > 0) setIsVideoReady(true);
          }}
          onResize={(e) => {
            if (e.currentTarget.videoWidth > 0) setIsVideoReady(true);
          }}
          className={`absolute inset-0 w-full h-full min-w-full min-h-full object-cover transition-opacity duration-150 ${
            isVideoReady ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Cuadrícula de Ayuda para Encuadre de Trabajo */}
        {showGrid && !cameraError && (
          <div className="absolute inset-0 pointer-events-none z-10 grid grid-cols-3 grid-rows-3 border border-white/10">
            <div className="border-r border-b border-white/10"></div>
            <div className="border-r border-b border-white/10"></div>
            <div className="border-b border-white/10"></div>
            <div className="border-r border-b border-white/10"></div>
            <div className="border-r border-b border-white/10"></div>
            <div className="border-b border-white/10"></div>
            <div className="border-r border-white/10"></div>
            <div className="border-r border-white/10"></div>
            <div></div>
          </div>
        )}

        {/* Efecto Flash Obturador */}
        {flashActive && (
          <div className="absolute inset-0 bg-white z-30 transition-opacity duration-150 animate-fade-out pointer-events-none"></div>
        )}

        {/* Notificación Toast Flotante */}
        {toastMessage && (
          <div className="absolute top-4 z-30 bg-emerald-500 text-slate-950 font-black px-4 py-2 rounded-2xl shadow-xl flex items-center gap-2 text-xs border border-emerald-300 animate-bounce">
            <Check className="h-4 w-4 stroke-[3]" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* Mensaje de Error si la Cámara no puede abrirse (ej. sin HTTPS o permisos denegados) */}
        {cameraError && (
          <div className="relative z-20 max-w-xs mx-auto p-4 bg-slate-900/90 backdrop-blur-md border border-white/10 rounded-2xl text-center space-y-3 text-white">
            <div className="w-12 h-12 mx-auto rounded-full bg-amber-500/20 text-amber-400 flex items-center justify-center">
              <Camera className="h-6 w-6" />
            </div>
            <div>
              <h4 className="text-sm font-bold">Cámara en Vivo No Disponible</h4>
              <p className="text-xs text-slate-300 mt-1">
                {cameraError === 'permission_denied'
                  ? 'Permiso de cámara denegado. Permite el acceso o utiliza la cámara nativa.'
                  : 'Para activar la cámara en vivo en teléfonos móviles se requiere conexión HTTPS o permisos del navegador.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => fallbackInputRef.current?.click()}
              className="w-full py-2.5 px-4 bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-black text-xs rounded-xl shadow-lg transition active:scale-95 cursor-pointer"
            >
              Abrir Cámara del Teléfono
            </button>
          </div>
        )}

        {/* HUD EN TIEMPO REAL: Exactamente igual a Timestamp Camera Pro */}
        {!cameraError && (
          <div className="absolute bottom-3 right-3 z-20 pointer-events-none max-w-[85%] text-right select-none">
            <div className="p-2 sm:p-2.5 rounded-xl bg-black/40 backdrop-blur-xs border border-white/10 shadow-2xl">
              {hudLines.map((line, idx) => (
                <div
                  key={idx}
                  className="text-white font-semibold text-[11px] sm:text-xs leading-[1.32] tracking-wide"
                  style={{
                    textShadow: '0 1px 3px rgba(0,0,0,0.95), 0 0 5px rgba(0,0,0,0.9), 1px 1px 2px #000, -1px -1px 2px #000'
                  }}
                >
                  {line}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Categoría Activa flotando en la esquina inferior izquierda */}
        {!cameraError && (
          <div className="absolute bottom-3 left-3 z-20 pointer-events-none">
            <div className="px-2.5 py-1 rounded-xl bg-cyan-500/90 text-slate-950 font-black text-[11px] shadow-lg flex items-center gap-1.5 border border-cyan-300">
              <Camera className="h-3.5 w-3.5 stroke-[2.5]" />
              <span>{category}</span>
            </div>
          </div>
        )}
      </div>

      {/* 4. Barra Inferior de Disparo y Acciones */}
      {pendingRetryPhoto && (
        <div className="relative z-30 px-4 py-2.5 bg-rose-950/95 border-t border-rose-500/40 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0" />
            <p className="text-[11px] font-bold text-rose-100 truncate">
              Foto de &quot;{pendingRetryPhoto.category}&quot; lista para reintentar
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPendingRetryPhoto(null)}
              disabled={capturing}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-slate-300 bg-white/10 hover:bg-white/15 cursor-pointer"
            >
              Descartar
            </button>
            <button
              type="button"
              onClick={handleRetryPendingSave}
              disabled={capturing}
              className="px-3 py-1.5 rounded-lg text-[11px] font-black text-slate-950 bg-amber-400 hover:bg-amber-300 active:scale-95 cursor-pointer"
            >
              {capturing ? 'Guardando...' : 'Reintentar'}
            </button>
          </div>
        </div>
      )}

      <div
        className="relative z-20 px-4 pt-3 bg-gradient-to-t from-black via-black/95 to-transparent flex items-center justify-between gap-4 shrink-0"
        style={{
          paddingBottom: 'max(env(safe-area-inset-bottom, 0px) + 12px, 1.25rem)'
        }}
      >
        {/* Esquina Izquierda: Botón Automático */}
        <div className="flex-1 flex justify-start">
          {onAutoAdvanceToggle && (
            <button
              type="button"
              onClick={() => onAutoAdvanceToggle(!autoAdvance)}
              className={`px-3 py-2 rounded-xl border text-xs font-black transition cursor-pointer flex items-center gap-1.5 shadow-md active:scale-95 ${
                autoAdvance
                  ? 'bg-cyan-500/25 border-cyan-400/60 text-cyan-300 ring-1 ring-cyan-400/30'
                  : 'bg-white/5 border-white/10 text-slate-400 hover:text-white'
              }`}
              title="Avanzar automáticamente de paso al tirar cada foto"
            >
              <span>Auto</span>
              <span className={`w-2 h-2 rounded-full transition ${autoAdvance ? 'bg-cyan-400 shadow-[0_0_8px_#22d3ee]' : 'bg-slate-600'}`}></span>
            </button>
          )}
        </div>

        {/* Botón Disparador Central Grande (Shutter) */}
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={handleCapturePhoto}
            disabled={capturing || Boolean(cameraError)}
            className="group relative w-18 h-18 sm:w-20 sm:h-20 rounded-full border-4 border-white/80 p-1 flex items-center justify-center transition active:scale-90 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xl shadow-cyan-500/20"
            title="Tirar foto con sello GPS exacto"
          >
            <div className={`w-full h-full rounded-full transition-all duration-150 ${
              capturing ? 'bg-cyan-400 scale-90 animate-pulse' : 'bg-white group-hover:bg-cyan-100'
            }`}></div>
          </button>
        </div>

        {/* Esquina Derecha: Botón Listo (con protección anti-cierre mientras se guarda) */}
        <div className="flex-1 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={capturing}
            className={`px-4 py-2 rounded-xl font-black text-xs transition shadow-lg flex items-center gap-1.5 ${
              capturing
                ? 'bg-slate-800 border border-slate-700 text-cyan-300 opacity-90 cursor-not-allowed shadow-none'
                : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 active:scale-95 cursor-pointer'
            }`}
            title={capturing ? 'Guardando foto de evidencia en el servidor...' : 'Terminar y volver a la orden'}
          >
            {capturing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
                <span>Guardando...</span>
              </>
            ) : (
              <>
                <Check className="h-4 w-4 stroke-[3]" />
                <span>Listo</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
