import { type ReactNode, useId } from "react";

export function SegmentedControl<const Value extends string>({
  label,
  value,
  options,
  disabled,
  className,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: ReactNode }[];
  disabled?: boolean;
  className?: string;
  onChange(value: Value): void;
}) {
  const name = useId();
  return (
    <fieldset
      className={className ? `matter-segmented ${className}` : "matter-segmented"}
      aria-label={label}
      disabled={disabled}
    >
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
