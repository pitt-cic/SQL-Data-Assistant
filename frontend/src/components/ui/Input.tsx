import type { InputHTMLAttributes } from 'react';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
}

export function Input({ label, error, id, className = '', ...props }: InputProps) {
  const inputId = id || label.toLowerCase().replace(/\s+/g, '-');

  return (
    <div className="w-full">
      <label htmlFor={inputId} className="block text-sm font-medium text-fg-secondary mb-1">
        {label}
      </label>
      <input
        id={inputId}
        className={`
          w-full px-4 py-3 rounded-lg border bg-page text-fg placeholder:text-fg-muted transition-colors duration-200
          focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent
          ${error ? 'border-critical focus:ring-critical' : 'border-line'}
          ${className}
        `}
        {...props}
      />
      {error && <p className="mt-1 text-sm text-critical">{error}</p>}
    </div>
  );
}
