import React, { useState, useEffect } from 'react';
import { 
  X, DollarSign, Calendar, Tag, FileText, Camera, 
  Upload, Fuel, Wrench, Car, Utensils, Smartphone, Shield, Package, Home, Check,
  AlertCircle, SlidersHorizontal, RotateCcw, ZoomIn, Briefcase, User, Hotel, HeartPulse
} from 'lucide-react';
import { getLocalDateStr } from '../utils/dateUtils';
import AddExtraTripModal from './AddExtraTripModal';
import { deleteWorkdayTrip } from '../services/workdayService';

const DEFAULT_QUICK_AMOUNTS = [20, 35, 50, 75, 100];

function getStoredQuickAmounts() {
  try {
    const saved = localStorage.getItem('xfinity_expense_quick_amounts');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((v) => Number(v) || 0).slice(0, 5);
      }
    }
  } catch (e) {
    console.warn('Error reading quick amounts from localStorage:', e);
  }
  return DEFAULT_QUICK_AMOUNTS;
}

export const BUSINESS_CATEGORIES = [
  { id: 'Vehículo', label: 'Vehículo / Van', desc: 'Taller, llantas, mecánico', icon: Car, color: 'text-blue-400' },
  { id: 'Combustible', label: 'Combustible Van', desc: 'Gasolina y diésel de trabajo', icon: Fuel, color: 'text-amber-400' },
  { id: 'Herramientas', label: 'Herramientas', desc: 'Taladros, palas, spray', icon: Wrench, color: 'text-cyan-400' },
  { id: 'Seguros y Licencia', label: 'Seguros & Licencias', desc: 'General Liability, licencias', icon: Shield, color: 'text-purple-400' },
  { id: 'Alojamiento', label: 'Hoteles / Estancias', desc: 'Hospedaje de trabajo', icon: Hotel, color: 'text-emerald-400' },
  { id: 'Otros Gastos', label: 'Otros Trabajo', desc: 'Gastos operativos de calle', icon: Briefcase, color: 'text-slate-300' },
];

export const PERSONAL_CATEGORIES = [
  { id: 'Pago de Renta', label: 'Pago de Renta', desc: 'Vivienda residencial', icon: Home, color: 'text-rose-400' },
  { id: 'Comida', label: 'Comida / Súper', desc: 'Alimentación personal y súper', icon: Utensils, color: 'text-orange-400' },
  { id: 'Auto Personal', label: 'Auto Personal', desc: 'Vehículo privado familiar', icon: Car, color: 'text-indigo-400' },
  { id: 'Teléfono', label: 'Teléfono / Internet', desc: 'Plan móvil y conectividad', icon: Smartphone, color: 'text-teal-400' },
  { id: 'Salud y Médicos', label: 'Salud & Médicos', desc: 'Farmacia y consultas', icon: HeartPulse, color: 'text-pink-400' },
  { id: 'Otros Personal', label: 'Otros Personal', desc: 'Gastos personales varios', icon: User, color: 'text-slate-400' },
];

export const CATEGORIES = [...BUSINESS_CATEGORIES, ...PERSONAL_CATEGORIES];

export default function AddExpenseModal({ isOpen, onClose, onExpenseAdded, initialDate }) {
  const [expenseScope, setExpenseScope] = useState('business'); // 'business' | 'personal'
  const [category, setCategory] = useState(BUSINESS_CATEGORIES[0].id);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [expenseDate, setExpenseDate] = useState(initialDate || getLocalDateStr());
  const [receiptFiles, setReceiptFiles] = useState([]);
  const [receiptPreviews, setReceiptPreviews] = useState([]);
  const [previewEnlargedPhoto, setPreviewEnlargedPhoto] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [quickAmounts, setQuickAmounts] = useState(() => getStoredQuickAmounts());
  const [isEditingQuick, setIsEditingQuick] = useState(false);
  const [tempQuickAmounts, setTempQuickAmounts] = useState(() => getStoredQuickAmounts());

  // Millaje opcional para viajes de gastos de negocio
  const [isMileageEnabled, setIsMileageEnabled] = useState(false);
  const [showTripModal, setShowTripModal] = useState(false);
  const [attachedTrip, setAttachedTrip] = useState(null);

  // Sincronizar configuración de millas, resetear formulario limpio y revocar Blob URLs al abrir/cerrar
  useEffect(() => {
    if (isOpen) {
      setAmount('');
      setDescription('');
      setExpenseDate(initialDate || getLocalDateStr());
      setError(null);
      setPreviewEnlargedPhoto(null);
      setAttachedTrip(null);
      setReceiptFiles([]);
      setReceiptPreviews((prev) => {
        prev.forEach((url) => {
          if (url && url.startsWith('blob:')) {
            try { URL.revokeObjectURL(url); } catch (_) {}
          }
        });
        return [];
      });
      try {
        const cached = localStorage.getItem('xfinity_cached_settings');
        if (cached) {
          const parsed = JSON.parse(cached);
          setIsMileageEnabled(parsed.mileage_tracking_enabled === '1' || parsed.mileage_tracking_enabled === true);
        }
      } catch (_) {}
    } else {
      setReceiptPreviews((prev) => {
        prev.forEach((url) => {
          if (url && url.startsWith('blob:')) {
            try { URL.revokeObjectURL(url); } catch (_) {}
          }
        });
        return [];
      });
      setReceiptFiles([]);
    }
  }, [isOpen, initialDate]);

  if (!isOpen) return null;

  const handlePhotoSelect = (e) => {
    const rawFiles = Array.from(e.target.files || []);
    if (rawFiles.length === 0) return;

    // Generar previews instantáneos con URL.createObjectURL para feedback visual inmediato
    const newPreviews = rawFiles.map((f) => URL.createObjectURL(f));
    setReceiptPreviews((prev) => [...prev, ...newPreviews]);
    setReceiptFiles((prev) => [...prev, ...rawFiles]);

    e.target.value = '';
  };

  const handleRemoveReceiptPhoto = (idx) => {
    setReceiptPreviews((prev) => {
      const target = prev[idx];
      if (target && target.startsWith('blob:')) {
        try { URL.revokeObjectURL(target); } catch (_) {}
      }
      return prev.filter((_, i) => i !== idx);
    });
    setReceiptFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanAmount = String(amount).replace(/[^0-9.]/g, '');
    const numAmount = parseFloat(cleanAmount);
    if (isNaN(numAmount) || numAmount <= 0) {
      setError('Por favor ingresa un monto numérico válido mayor a $0.00 (ej. 45.00)');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append('expense_date', expenseDate);
      formData.append('category', category);
      formData.append('expense_type', expenseScope);
      formData.append('description', description.trim() || category);
      formData.append('amount', numAmount);
      receiptFiles.forEach((file) => {
        const safeName = file.name || 'ticket.jpg';
        formData.append('receipt_photos', file, safeName);
      });

      const res = await fetch('/api/expenses', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || 'Error al guardar el gasto');
      }

      // Revocar previews temporales
      receiptPreviews.forEach((url) => {
        if (url && url.startsWith('blob:')) {
          try { URL.revokeObjectURL(url); } catch (_) {}
        }
      });

      // Reset & notify
      setAmount('');
      setDescription('');
      setReceiptFiles([]);
      setReceiptPreviews([]);
      setAttachedTrip(null);
      if (onExpenseAdded) onExpenseAdded();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const rollbackAttachedTrip = async (tripToRemove = attachedTrip) => {
    if (tripToRemove?.id) {
      try {
        await deleteWorkdayTrip({
          date: tripToRemove.date || expenseDate || getLocalDateStr(),
          tripId: tripToRemove.id
        });
      } catch (_) {}
    }
    setAttachedTrip(null);
  };

  const handleSafeClose = async () => {
    if (attachedTrip) {
      await rollbackAttachedTrip(attachedTrip);
    }
    onClose();
  };

  const numParsed = parseFloat(String(amount).replace(/[^0-9.]/g, ''));
  const displayAmount = !isNaN(numParsed) && numParsed > 0 ? `$${numParsed.toFixed(2)}` : '$0.00';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-md animate-fade-in modal-overlay-safe">
      <div 
        className="bg-[#101722] border border-white/10 rounded-3xl max-w-sm sm:max-w-md w-full max-h-[78dvh] sm:max-h-[82dvh] modal-sheet-compact flex flex-col overflow-hidden shadow-2xl text-white my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Cockpit */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-white/10 flex items-center justify-between bg-slate-900/70 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-rose-500 to-amber-500 flex items-center justify-center shadow-lg shadow-rose-500/20 text-white font-bold shrink-0">
              <DollarSign className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-white uppercase tracking-wider font-mono truncate">
                Registrar Gasto
              </h3>
              <p className="text-[11px] text-slate-400 font-mono truncate">
                Deducciones operativas e insumos
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSafeClose}
            className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-slate-400 hover:text-white transition shrink-0 ml-2"
            title="Cerrar ventana"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3-box KPI bar con Estética Cockpit Refinada */}
        <div className="grid grid-cols-3 gap-2 px-4 py-3 bg-[#0d141e]/90 border-b border-white/10 shrink-0 text-center">
          <div className="bg-[#141d2a] border border-rose-500/25 rounded-2xl py-2 px-2 flex flex-col items-center justify-center min-h-[58px] shadow-sm">
            <span className="block text-[9.5px] uppercase tracking-wider text-slate-400 font-bold mb-1">
              Monto USD
            </span>
            <span className="text-xs sm:text-sm font-black font-mono text-rose-400 leading-none">
              {displayAmount}
            </span>
          </div>

          <div className="bg-[#141d2a] border border-amber-500/25 rounded-2xl py-2 px-2 flex flex-col items-center justify-center min-h-[58px] shadow-sm min-w-0">
            <span className="block text-[9px] uppercase tracking-wider text-slate-400 font-bold mb-0.5">
              {expenseScope === 'business' ? '💼 Negocio' : '👤 Personal'}
            </span>
            <span className="text-xs sm:text-sm font-black text-amber-300 font-mono leading-none truncate w-full px-1 block" title={category}>
              {category}
            </span>
          </div>

          <div className="bg-[#141d2a] border border-cyan-500/25 rounded-2xl py-2 px-2 flex flex-col items-center justify-center min-h-[58px] shadow-sm">
            <span className="block text-[9.5px] uppercase tracking-wider text-slate-400 font-bold mb-1">
              Tickets
            </span>
            <span className="text-xs sm:text-sm font-black text-cyan-400 font-mono leading-none">
              {receiptFiles.length} {receiptFiles.length === 1 ? 'adjunto' : 'adjuntos'}
            </span>
          </div>
        </div>

        {/* Form Body con Scroll Refinado */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
          <div className="p-4 overflow-y-auto space-y-3.5 flex-1 min-h-0 sleek-scroll">
            
            {/* Mensaje de error si ocurre */}
            {error && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>{error}</span>
              </div>
            )}

            {/* Input de Monto */}
            <div>
              <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400 mb-1.5">
                Monto del Gasto ($ USD) *
              </label>

              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xl font-black text-rose-400 font-mono">
                  $
                </span>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
                  autoFocus
                  required
                  className="w-full bg-[#16202c] border border-white/10 focus:border-rose-500/60 focus:ring-1 focus:ring-rose-500/40 rounded-2xl py-2.5 pl-8 pr-12 text-xl font-black text-white font-mono placeholder-slate-600 outline-none transition"
                />
                <button
                  type="button"
                  onClick={() => {
                    setTempQuickAmounts([...quickAmounts]);
                    setIsEditingQuick((prev) => !prev);
                  }}
                  className={`absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-xl flex items-center justify-center border transition cursor-pointer active:scale-90 ${
                    isEditingQuick
                      ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/50 shadow-sm shadow-cyan-500/20'
                      : 'bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white border-white/10'
                  }`}
                  title="Configurar atajos de precio"
                >
                  <SlidersHorizontal className="w-4 h-4" />
                </button>
              </div>

              {/* Panel de Configuración de Atajos de Precio */}
              {isEditingQuick && (
                <div className="bg-[#121b28] border border-cyan-500/40 rounded-2xl p-3 my-2.5 shadow-xl shadow-cyan-950/40 animate-in fade-in zoom-in-95 duration-150 space-y-2.5">
                  <div className="flex items-center justify-between border-b border-white/10 pb-2">
                    <div className="flex items-center gap-1.5">
                      <div className="w-5 h-5 rounded-lg bg-cyan-500/20 flex items-center justify-center text-cyan-400">
                        <SlidersHorizontal className="w-3 h-3 stroke-[2.5]" />
                      </div>
                      <span className="text-[11px] font-black uppercase tracking-wider text-cyan-300 font-mono">
                        Atajos de Precio Personalizados
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsEditingQuick(false)}
                      className="w-5 h-5 rounded-md hover:bg-white/10 flex items-center justify-center text-slate-400 hover:text-white transition cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <p className="text-[10px] text-slate-400 leading-tight">
                    Define los 5 montos frecuentes (ej: renta <strong className="text-rose-400 font-mono">$850</strong>, combustible <strong className="text-amber-400 font-mono">$45</strong>) para aplicarlos con un solo toque:
                  </p>

                  <div className="grid grid-cols-5 gap-1.5">
                    {tempQuickAmounts.map((val, idx) => (
                      <div key={idx} className="flex flex-col gap-1">
                        <span className="text-[9px] font-mono text-slate-400 font-bold text-center block">
                          Atajo #{idx + 1}
                        </span>
                        <div className="relative">
                          <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-slate-400 font-bold">
                            $
                          </span>
                          <input
                            type="number"
                            min="1"
                            step="any"
                            value={val}
                            onChange={(e) => {
                              const next = [...tempQuickAmounts];
                              next[idx] = e.target.value.replace(/[^0-9.]/g, '');
                              setTempQuickAmounts(next);
                            }}
                            className="w-full bg-[#182333] border border-white/15 focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400/30 rounded-xl py-1.5 pl-4 pr-1 text-xs font-mono font-black text-white text-center outline-none transition"
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-white/5 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const defaults = [20, 35, 50, 75, 100];
                        setTempQuickAmounts(defaults);
                        setQuickAmounts(defaults);
                        try {
                          localStorage.setItem('xfinity_expense_quick_amounts', JSON.stringify(defaults));
                        } catch (_) {}
                      }}
                      className="text-[10.5px] font-bold text-slate-400 hover:text-rose-300 flex items-center gap-1 transition px-2 py-1 rounded-lg hover:bg-white/5 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Restablecer</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const cleaned = tempQuickAmounts.map((v) => {
                          const n = parseFloat(v);
                          return isNaN(n) || n <= 0 ? 1 : n;
                        });
                        setQuickAmounts(cleaned);
                        setTempQuickAmounts(cleaned);
                        try {
                          localStorage.setItem('xfinity_expense_quick_amounts', JSON.stringify(cleaned));
                        } catch (_) {}
                        setIsEditingQuick(false);
                      }}
                      className="py-1 px-3 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-[10.5px] rounded-xl flex items-center gap-1 transition active:scale-95 shadow-sm shadow-cyan-500/30 cursor-pointer"
                    >
                      <Check className="w-3 h-3 stroke-[3]" />
                      <span>Guardar</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Botones de Montos Rápidos (Grid Adaptativo sin scroll tosco) */}
              <div className="grid grid-cols-5 gap-1.5 mt-2.5">
                {quickAmounts.map((q, idx) => (
                  <button
                    type="button"
                    key={idx}
                    onClick={() => setAmount(String(q))}
                    className={`py-1.5 px-1 rounded-xl text-xs font-black font-mono transition active:scale-95 text-center shadow-xs cursor-pointer border ${
                      Number(amount) === Number(q)
                        ? 'bg-rose-500/20 text-rose-300 border-rose-500/50 ring-1 ring-rose-500/30 font-black'
                        : 'bg-[#141d2a] hover:bg-[#1e2a3a] text-slate-300 hover:text-white border-white/10 hover:border-cyan-500/35'
                    }`}
                    title={`Fijar monto en $${q}`}
                  >
                    ${q}
                  </button>
                ))}
              </div>
            </div>

            {/* Selección de Tipo (Negocio vs Personal) y Categoría */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400">
                  Tipo de Gasto & Categoría
                </label>
                <span className={`text-[9.5px] font-black px-2 py-0.5 rounded-md font-mono ${
                  expenseScope === 'business'
                    ? 'bg-blue-500/15 text-blue-300 border border-blue-500/30'
                    : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                }`}>
                  {expenseScope === 'business' ? '💼 Trabajo / Negocio' : '👤 Privado / Personal'}
                </span>
              </div>

              {/* Selector Segmentado de 2 Enunciados */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#0c131d] rounded-xl border border-white/10 mb-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setExpenseScope('business');
                    if (!BUSINESS_CATEGORIES.some((c) => c.id === category)) {
                      setCategory(BUSINESS_CATEGORIES[0].id);
                    }
                  }}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg text-xs font-bold transition active:scale-95 cursor-pointer ${
                    expenseScope === 'business'
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-900/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                  }`}
                >
                  <Briefcase className="w-3.5 h-3.5" />
                  <span>Negocio / Trabajo</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setExpenseScope('personal');
                    if (attachedTrip) rollbackAttachedTrip(attachedTrip);
                    if (!PERSONAL_CATEGORIES.some((c) => c.id === category)) {
                      setCategory(PERSONAL_CATEGORIES[0].id);
                    }
                  }}
                  className={`flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg text-xs font-bold transition active:scale-95 cursor-pointer ${
                    expenseScope === 'personal'
                      ? 'bg-rose-600 text-white shadow-md shadow-rose-900/50'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                  }`}
                >
                  <User className="w-3.5 h-3.5" />
                  <span>Personal</span>
                </button>
              </div>

              {/* 6 Categorías exactas del ámbito activo (grilla simétrica 2x3 igual en Negocio y Personal) */}
              <div className="grid grid-cols-2 gap-1.5">
                {(expenseScope === 'business' ? BUSINESS_CATEGORIES : PERSONAL_CATEGORIES).map((cat) => {
                  const Icon = cat.icon;
                  const isSelected = category === cat.id;
                  return (
                    <button
                      type="button"
                      key={cat.id}
                      onClick={() => setCategory(cat.id)}
                      className={`flex items-center gap-2 p-2 rounded-xl border text-left text-xs transition cursor-pointer ${
                        isSelected
                          ? expenseScope === 'business'
                            ? 'border-blue-500/70 bg-blue-500/20 text-white font-bold ring-1 ring-blue-500/40 shadow-sm'
                            : 'border-rose-500/70 bg-rose-500/20 text-white font-bold ring-1 ring-rose-500/40 shadow-sm'
                          : 'border-white/5 bg-[#16202c] text-slate-400 hover:text-slate-200 hover:bg-[#1f2d3d]'
                      }`}
                    >
                      <Icon className={`w-3.5 h-3.5 shrink-0 ${isSelected ? (expenseScope === 'business' ? 'text-blue-300' : 'text-rose-300') : cat.color}`} />
                      <div className="min-w-0">
                        <span className="truncate text-[11px] block">{cat.label}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Botón de Viaje Extra / Millaje para Gastos de Negocio (Ubicado arriba de la descripción) */}
            {isMileageEnabled && expenseScope === 'business' && (
              <div className="p-2.5 rounded-2xl bg-[#141d2a] border border-cyan-500/25 flex items-center justify-between gap-2 shadow-xs select-none">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-xl bg-cyan-500/20 text-cyan-300 flex items-center justify-center shrink-0">
                    <Car className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-xs font-bold text-white block truncate">
                      ¿Manejaste para esta compra?
                    </span>
                    <span className="text-[10px] text-slate-400 block truncate font-mono">
                      {attachedTrip 
                        ? `✓ ${attachedTrip.miles} mi (${attachedTrip.destination})`
                        : 'Calcula con Mapbox y suma las millas a la jornada'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {attachedTrip && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm('¿Quitar este viaje extra y descontar sus millas de la jornada?')) return;
                        if (attachedTrip.id) {
                          await deleteWorkdayTrip({
                            date: attachedTrip.date || expenseDate || getLocalDateStr(),
                            tripId: attachedTrip.id
                          });
                        }
                        setAttachedTrip(null);
                      }}
                      className="p-1 rounded-lg bg-white/5 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition cursor-pointer"
                      title="Quitar viaje y descontar millas de la jornada"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowTripModal(true)}
                    className={`px-2.5 py-1 rounded-xl text-[10.5px] font-bold transition active:scale-95 cursor-pointer shrink-0 ${
                      attachedTrip
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-400/30'
                        : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950 shadow-sm'
                    }`}
                  >
                    {attachedTrip ? 'Modificar' : '+ Añadir Millas'}
                  </button>
                </div>
              </div>
            )}

            {/* Descripción (Opcional) */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400">
                  Descripción (Opcional)
                </label>
                <span className="text-[10px] text-slate-500 font-mono">
                  Por defecto: {category}
                </span>
              </div>
              <input
                type="text"
                placeholder={`Ej: ${category === 'Combustible' ? 'Gasolina Van de trabajo' : category === 'Herramientas' ? 'Brocas 3/8, Conectores' : 'Detalle opcional...'}`}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full bg-[#16202c] border border-white/10 focus:border-rose-500/50 rounded-xl py-2 px-3 text-xs text-white placeholder-slate-600 outline-none transition"
              />
            </div>

            {/* Fecha del Gasto */}
            <div>
              <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400 mb-1">
                Fecha del Gasto
              </label>
              <div className="relative">
                <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="date"
                  value={expenseDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    if (attachedTrip && attachedTrip.date && attachedTrip.date !== nextDate) {
                      rollbackAttachedTrip(attachedTrip);
                    }
                    setExpenseDate(nextDate);
                  }}
                  className="w-full bg-[#16202c] border border-white/10 focus:border-rose-500/50 rounded-xl py-2 pl-9 pr-3 text-xs text-white outline-none transition font-mono"
                />
              </div>
            </div>

            {/* Comprobantes o Tickets Adjuntos */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="block text-[10px] uppercase font-bold tracking-wider text-slate-400">
                  Comprobante o Ticket (Opcional)
                </label>
                {receiptPreviews.length > 0 && (
                  <span className="text-[10px] font-bold text-rose-400 font-mono">
                    {receiptPreviews.length} {receiptPreviews.length === 1 ? 'ticket adjunto' : 'tickets adjuntos'}
                  </span>
                )}
              </div>

              {/* Botones de Acción Estilizados */}
              <div className="grid grid-cols-2 gap-2">
                <label className="py-2.5 px-3 bg-[#16202c] hover:bg-[#1f2d3d] border border-white/10 hover:border-cyan-500/40 rounded-xl text-xs font-bold text-slate-200 flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer shadow-xs text-center">
                  <Camera className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span>+ Cámara</span>
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handlePhotoSelect}
                    className="hidden"
                  />
                </label>

                <label className="py-2.5 px-3 bg-[#16202c] hover:bg-[#1f2d3d] border border-white/10 hover:border-cyan-500/40 rounded-xl text-xs font-bold text-slate-200 flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer shadow-xs text-center">
                  <Upload className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>+ Galería</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handlePhotoSelect}
                    className="hidden"
                  />
                </label>
              </div>

              {/* Tira Horizontal de Tickets con Scroll Estilizado y Click para Agrandar */}
              {receiptPreviews.length > 0 && (
                <div className="space-y-1 pt-1">
                  <div className="flex items-center gap-2 overflow-x-auto pb-2 pt-1 sleek-scroll">
                    {receiptPreviews.map((src, idx) => (
                      <div
                        key={idx}
                        onClick={() => setPreviewEnlargedPhoto(src)}
                        className="relative w-20 h-16 flex-shrink-0 rounded-2xl overflow-hidden border border-white/15 bg-[#0d141e] shadow-sm group hover:border-cyan-500/60 transition cursor-pointer"
                        title="Toca para agrandar y ver foto completa"
                      >
                        <img src={src} alt={`Ticket ${idx + 1}`} className="w-full h-full object-cover group-hover:scale-105 transition" />
                        <div className="absolute inset-0 bg-black/20 group-hover:bg-black/40 transition flex items-center justify-center opacity-0 group-hover:opacity-100 pointer-events-none">
                          <ZoomIn className="w-4 h-4 text-cyan-300 drop-shadow" />
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveReceiptPhoto(idx);
                          }}
                          className="absolute top-1 right-1 p-1 rounded-full bg-rose-600/90 hover:bg-rose-500 text-white shadow active:scale-90 transition cursor-pointer z-10"
                          title="Quitar ticket"
                        >
                          <X className="w-2.5 h-2.5 stroke-[2.5]" />
                        </button>
                        <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded-lg bg-black/80 backdrop-blur-xs text-[9px] font-mono text-cyan-300 font-bold border border-white/10 pointer-events-none">
                          #{idx + 1}
                        </span>
                      </div>
                    ))}
                  </div>
                  <p className="text-[10px] text-cyan-400 font-medium flex items-center gap-1">
                    <ZoomIn className="w-3 h-3 stroke-[2.5]" />
                    <span>Toca cualquier foto para agrandarla y verificarla</span>
                  </p>
                </div>
              )}
            </div>

            {/* Nota Informativa */}
            <div className="bg-[#16202c] border border-white/5 p-2.5 rounded-2xl text-[10px] text-slate-400 flex items-start gap-2">
              <span className="text-amber-400 shrink-0 font-bold">ℹ️</span>
              <p className="leading-tight">
                <strong className="text-slate-300">Nota:</strong> Este gasto se deduce de tus ingresos brutos para el cálculo del balance neto.
              </p>
            </div>
          </div>

          {/* Footer Estandarizado Cockpit */}
          <div className="px-4 py-3 border-t border-white/10 bg-slate-900/80 flex items-center justify-between gap-3 shrink-0">
            <button
              type="button"
              onClick={handleSafeClose}
              disabled={loading}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-bold rounded-xl transition active:scale-95 border border-white/10"
            >
              Cancelar
            </button>

            <button
              type="submit"
              disabled={loading}
              className="py-2.5 px-5 rounded-xl bg-gradient-to-r from-rose-500 to-amber-600 hover:from-rose-400 hover:to-amber-500 text-white font-black text-xs shadow-lg shadow-rose-500/25 flex items-center justify-center gap-1.5 transition active:scale-95 disabled:opacity-50"
            >
              {loading ? (
                <span>Guardando...</span>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5 stroke-[3]" />
                  <span>Guardar Gasto</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      {/* MODAL FULLSCREEN PARA AGRANDAR Y VISUALIZAR EL TICKET / COMPROBANTE */}
      {previewEnlargedPhoto && (
        <div
          onClick={() => setPreviewEnlargedPhoto(null)}
          className="fixed inset-0 z-[100] bg-black/95 backdrop-blur-md flex flex-col items-center justify-between p-4 animate-fade-in select-none"
          style={{
            paddingTop: 'max(env(safe-area-inset-top, 0px) + 12px, 1rem)',
            paddingBottom: 'max(env(safe-area-inset-bottom, 0px) + 16px, 1.25rem)'
          }}
        >
          {/* Barra superior con botón X despejado sin tapar la foto */}
          <div className="w-full flex items-center justify-between px-2 py-1 shrink-0 z-50">
            <span className="text-xs font-bold text-slate-300 bg-white/10 px-3 py-1 rounded-full border border-white/10">
              Vista previa del Ticket
            </span>
            <button
              type="button"
              onClick={() => setPreviewEnlargedPhoto(null)}
              className="p-2.5 rounded-full bg-slate-900/90 text-white hover:text-cyan-400 border border-white/20 shadow-2xl transition active:scale-90 cursor-pointer"
              title="Cerrar vista ampliada"
            >
              <X className="h-5 w-5 stroke-[2.5]" />
            </button>
          </div>

          {/* Contenedor central: foto en tamaño grande y nítido */}
          <div 
            className="flex-1 min-h-0 w-full flex items-center justify-center p-2"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={previewEnlargedPhoto}
              alt="Ticket ampliado"
              className="max-h-[65dvh] sm:max-h-[72dvh] max-w-[94vw] sm:max-w-lg w-auto h-auto rounded-2xl object-contain border border-white/15 shadow-2xl"
            />
          </div>

          {/* Botón inferior para cerrar */}
          <div className="shrink-0 pt-2 pb-1" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setPreviewEnlargedPhoto(null)}
              className="px-6 py-2.5 bg-[#16202c] hover:bg-[#1e2b3b] text-white border border-white/15 rounded-xl text-xs font-bold transition shadow-xl active:scale-95 cursor-pointer flex items-center gap-2"
            >
              <X className="h-4 w-4" />
              <span>Cerrar Vista</span>
            </button>
          </div>
        </div>
      )}

      {/* MODAL REUTILIZABLE: AÑADIR VIAJE EXTRA / LOGÍSTICA / MATERIAL */}
      <AddExtraTripModal
        isOpen={showTripModal}
        onClose={() => setShowTripModal(false)}
        activeDate={expenseDate || getLocalDateStr()}
        initialDestination={category === 'Combustible' ? 'Gasolinera' : category === 'Herramientas' ? 'Home Depot' : ''}
        initialReason={`Traslado para gasto de negocio: ${category}`}
        onTripSaved={async (updatedWorkday, tripData) => {
          // Si ya existía un viaje adjunto y el usuario pulsó "Modificar", eliminar el anterior para evitar duplicados
          if (attachedTrip?.id && tripData?.id && String(attachedTrip.id) !== String(tripData.id)) {
            try {
              await deleteWorkdayTrip({
                date: attachedTrip.date || expenseDate || getLocalDateStr(),
                tripId: attachedTrip.id
              });
            } catch (_) {}
          }
          setAttachedTrip(tripData);
          setShowTripModal(false);
        }}
      />
    </div>
  );
}
