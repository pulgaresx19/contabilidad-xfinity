import React from 'react';
import { MapPin, Check, X } from 'lucide-react';

export { isMileageTrackingEnabled, countsForIrsMileage } from '../utils/irsMileage';

export default function VisitedSiteToggle({ value, onChange }) {
  const visited = value !== false;
  return (
    <div className="space-y-1.5 p-2.5 rounded-xl bg-[#0d141e] border border-cyan-500/25">
      <div className="flex items-center gap-1.5">
        <MapPin className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
        <span className="text-[10.5px] font-bold text-cyan-200 uppercase tracking-wider">
          ¿Llegaste al lugar?
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => onChange(true)}
          className={`py-1.5 px-2 rounded-lg text-[11px] font-bold border flex items-center justify-center gap-1 transition active:scale-95 cursor-pointer ${
            visited
              ? 'bg-cyan-500 text-slate-950 border-cyan-400 shadow-sm'
              : 'bg-[#16202c] text-slate-300 border-white/10 hover:border-cyan-500/40'
          }`}
        >
          <Check className="h-3 w-3" />
          <span>Sí, fui</span>
        </button>
        <button
          type="button"
          onClick={() => onChange(false)}
          className={`py-1.5 px-2 rounded-lg text-[11px] font-bold border flex items-center justify-center gap-1 transition active:scale-95 cursor-pointer ${
            !visited
              ? 'bg-slate-600 text-white border-slate-400 shadow-sm'
              : 'bg-[#16202c] text-slate-300 border-white/10 hover:border-slate-400/50'
          }`}
        >
          <X className="h-3 w-3" />
          <span>No, nunca fui</span>
        </button>
      </div>
      <p className="text-[9.5px] text-slate-400 leading-snug">
        {visited
          ? 'Las millas hasta esta parada se suman al reporte del IRS.'
          : 'Esta parada no se suma a las millas del día.'}
      </p>
    </div>
  );
}
