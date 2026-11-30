import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { X, Trash2, Calendar, FileText, Sparkles, Eye, Check } from 'lucide-react';
import ZoomableImageViewer from './ZoomableImageViewer';
import { formatDateFriendly } from '../utils/dateUtils';

export default function DailyPhotosModal({
  isOpen,
  onClose,
  onSheetDeleted
}) {
  const [sheets, setSheets] = useState([]);
  const [loading, setLoading] = useState(false);
  const [sheetFilter, setSheetFilter] = useState('');
  const [selectedZoomSheet, setSelectedZoomSheet] = useState(null);

  // 1. Cargar las hojas y constancias de trabajo escaneadas con IA
  const fetchSheets = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/dispatch-sheets');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          setSheets(data);
        }
      }
    } catch (err) {
      console.warn('Error cargando hojas escaneadas:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      fetchSheets();
    }
  }, [isOpen, fetchSheets]);

  // 2. Filtrar comprobantes por el texto o fecha escrito por el usuario (igual que en Semanal)
  const filteredSheets = useMemo(() => {
    const query = sheetFilter.trim().toLowerCase();
    if (!query) return sheets;

    return sheets.filter((s) => {
      const matchDate = String(s.sheet_date || '').toLowerCase().includes(query);
      const matchFriendly = formatDateFriendly(s.sheet_date).toLowerCase().includes(query);
      const matchName = String(s.original_name || s.filename || '').toLowerCase().includes(query);
      const matchText = String(s.extracted_text || '').toLowerCase().includes(query);
      const matchOrders = String(s.orders_count || '').includes(query);
      return matchDate || matchFriendly || matchName || matchText || matchOrders;
    });
  }, [sheets, sheetFilter]);

  // 3. Eliminar permanentemente la hoja escaneada (tanto de base de datos como del disco duro)
  const handleDeleteSheet = async (sheet, e) => {
    if (e && e.stopPropagation) e.stopPropagation();

    const dateLabel = sheet.sheet_date ? formatDateFriendly(sheet.sheet_date) : 'esta fecha';
    const confirmMsg = `¿Eliminar para siempre esta constancia de trabajo (${dateLabel}) del disco de tu PC?\nEsta acción no se puede deshacer.`;
    
    if (!window.confirm(confirmMsg)) return;

    const idOrFilename = sheet.id || sheet.filename?.replace(/^sheets\//, '') || sheet.filename;

    // Actualización optimista inmediata en la interfaz
    setSheets((prev) => prev.filter((s) => (s.id ? s.id !== sheet.id : s.filename !== sheet.filename)));

    if (selectedZoomSheet && (selectedZoomSheet.id === sheet.id || selectedZoomSheet.filename === sheet.filename)) {
      setSelectedZoomSheet(null);
    }

    try {
      const res = await fetch(`/api/dispatch-sheets/${encodeURIComponent(idOrFilename)}`, {
        method: 'DELETE'
      });

      if (res.ok) {
        if (onSheetDeleted) onSheetDeleted(sheet);
      } else {
        const err = await res.json().catch(() => ({}));
        alert('Aviso: ' + (err.error || 'La constancia fue removida.'));
        if (onSheetDeleted) onSheetDeleted(sheet);
      }
    } catch (err) {
      console.warn('Error eliminando hoja escaneada:', err);
      if (onSheetDeleted) onSheetDeleted(sheet);
    }
  };

  const resolveSheetSrc = (sheet) => {
    if (!sheet) return '';
    if (sheet.photo_data) return sheet.photo_data;
    const fn = sheet.filename || '';
    if (fn.startsWith('data:') || fn.startsWith('http')) return fn;
    if (fn.startsWith('/')) return fn;
    if (fn.startsWith('sheets/')) return `/uploads/${fn}`;
    return `/uploads/sheets/${fn}`;
  };

  if (!isOpen) return null;

  return (
    <>
      <div 
        className="fixed inset-0 z-50 flex items-center justify-center p-3.5 sm:p-4 bg-black/85 backdrop-blur-md animate-fade-in modal-overlay-safe"
        style={{
          paddingTop: 'max(env(safe-area-inset-top, 0px) + 16px, 1.25rem)',
          paddingBottom: 'max(env(safe-area-inset-bottom, 0px) + 16px, 1.25rem)'
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {/* CONTENEDOR CON LAS PROPORCIONES EXACTAS DE CONSTANCIA DE RECIBOS (MAX-W-SM SM:MAX-W-MD Y H-[80DVH]) */}
        <div 
          className="bg-[#101722]/95 backdrop-blur-xl border border-white/10 rounded-3xl w-full max-w-sm sm:max-w-md h-[80dvh] sm:h-[82dvh] modal-sheet-compact flex flex-col overflow-hidden shadow-2xl text-white transition-all select-none"
          onClick={(e) => e.stopPropagation()}
        >
          {/* HEADER DEL MODAL (IDÉNTICO A CONSTANCIA DE RECIBOS) */}
          <div className="px-4 sm:px-5 py-3 border-b border-white/10 flex items-center justify-between bg-slate-900/80 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-cyan-500 to-emerald-500 flex items-center justify-center shadow-lg shadow-cyan-500/20 text-slate-950 font-bold shrink-0">
                <FileText className="w-4 h-4 stroke-[2.5]" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-black text-white uppercase tracking-wider font-mono truncate">
                  Constancia de Trabajos
                </h3>
                <p className="text-[11px] text-cyan-400/90 font-mono font-medium truncate">
                  {sheets.length} comprobante{sheets.length !== 1 ? 's' : ''} archivado{sheets.length !== 1 ? 's' : ''}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition shrink-0 cursor-pointer"
              title="Cerrar ventana"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* BUSCADOR / FILTRO DE TEXTO Y FECHA (IDÉNTICO A CONSTANCIA DE RECIBOS) */}
          <div className="p-3 bg-[#0d141f] border-b border-white/5 shrink-0">
            <div className="relative">
              <Calendar className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-cyan-400" />
              <input
                type="text"
                placeholder="Filtrar por fecha o trabajo (ej. 2026, Nov, 21)..."
                value={sheetFilter}
                onChange={(e) => setSheetFilter(e.target.value)}
                className="w-full bg-[#131b26] border border-white/10 focus:border-cyan-400 rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-slate-500 focus:outline-none transition shadow-inner font-medium"
              />
              {sheetFilter && (
                <button
                  type="button"
                  onClick={() => setSheetFilter('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5 cursor-pointer"
                  title="Borrar filtro de búsqueda"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* LISTA / GALERÍA DE COMPROBANTES CON SCROLL */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {sheets.length === 0 ? (
              <div className="py-16 text-center space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-center mx-auto text-slate-400">
                  <FileText className="h-6 w-6 stroke-[1.5]" />
                </div>
                <p className="text-xs font-bold text-slate-300">
                  No hay comprobantes de trabajo archivados aún
                </p>
                <p className="text-[11px] text-slate-500 max-w-xs mx-auto">
                  Al escanear las hojas de trabajo con la IA al inicio de la jornada, se archivarán automáticamente aquí con su fecha.
                </p>
              </div>
            ) : filteredSheets.length === 0 ? (
              <div className="py-12 text-center space-y-2">
                <p className="text-xs font-bold text-slate-300">
                  No se encontraron comprobantes con "{sheetFilter}"
                </p>
                <button
                  type="button"
                  onClick={() => setSheetFilter('')}
                  className="px-3 py-1 bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 rounded-xl text-xs font-bold cursor-pointer hover:bg-cyan-500/25 transition"
                >
                  Mostrar todos los comprobantes
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {filteredSheets.map((sheet, idx) => {
                  const sheetSrc = resolveSheetSrc(sheet);
                  const keyId = sheet.id ? `sheet-${sheet.id}` : `sheet-idx-${idx}-${sheet.filename}`;

                  return (
                    <div
                      key={keyId}
                      onClick={() => setSelectedZoomSheet(sheet)}
                      className="relative bg-[#131b26] border border-white/10 hover:border-cyan-500/40 rounded-2xl p-2 cursor-pointer transition select-none group shadow-md hover:shadow-cyan-500/10 space-y-1.5 active:scale-[0.98]"
                      title={`Ver comprobante del ${formatDateFriendly(sheet.sheet_date)}`}
                    >
                      {/* Thumbnail Container */}
                      <div className="relative aspect-[4/3] rounded-xl overflow-hidden bg-black/60 border border-white/5 flex items-center justify-center">
                        <img
                          src={sheetSrc}
                          alt="Comprobante de Trabajo"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          onError={(e) => {
                            e.target.onerror = null;
                            e.target.src = '/uploads/sample_sheet.jpg';
                          }}
                        />

                        {/* Botón de Eliminar (Papelera) */}
                        <button
                          type="button"
                          onClick={(e) => handleDeleteSheet(sheet, e)}
                          className="absolute top-1.5 left-1.5 w-7 h-7 rounded-lg bg-black/80 hover:bg-rose-600/90 text-slate-300 hover:text-white border border-white/10 flex items-center justify-center transition active:scale-90 z-10 cursor-pointer shadow-md"
                          title="Eliminar comprobante permanentemente"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>

                        {/* Badge de Conteo de Trabajos en la foto */}
                        <div className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-md bg-black/80 backdrop-blur-xs text-[9.5px] font-mono font-bold text-cyan-400 border border-white/10">
                          {sheet.orders_count > 0 ? `${sheet.orders_count} ${sheet.orders_count === 1 ? 'trabajo' : 'trabajos'}` : 'Hoja IA'}
                        </div>
                      </div>

                      {/* Información de la Fecha del Comprobante (Idéntico a Constancia de Recibos) */}
                      <div className="px-1">
                        <p className="text-xs font-black text-white truncate font-mono">
                          {formatDateFriendly(sheet.sheet_date) || 'Constancia del día'}
                        </p>
                        <p className="text-[10px] text-slate-400 truncate mt-0.5 font-medium flex items-center justify-between">
                          <span className="flex items-center gap-1">
                            <Calendar className="w-3 h-3 text-cyan-400/70 shrink-0" />
                            <span>{sheet.sheet_date || 'Sin fecha'}</span>
                          </span>
                          <span className="text-[9.5px] text-cyan-400 font-bold group-hover:underline">Ver &gt;</span>
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* VISOR FULLSCREEN INTERACTIVO (ZOOM Y PAN) */}
      {selectedZoomSheet && (
        <ZoomableImageViewer
          src={resolveSheetSrc(selectedZoomSheet)}
          alt="Constancia Escaneada"
          title={`Constancia de Trabajo • ${formatDateFriendly(selectedZoomSheet.sheet_date)}`}
          onClose={() => setSelectedZoomSheet(null)}
          extraFooterActions={
            <button
              type="button"
              onClick={(e) => handleDeleteSheet(selectedZoomSheet, e)}
              className="px-4 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 text-xs font-bold flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Eliminar comprobante</span>
            </button>
          }
        />
      )}
    </>
  );
}
