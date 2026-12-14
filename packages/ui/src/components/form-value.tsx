/**
 * The form-posting half of a custom control. A plain hidden input normally; when `required`, a visually hidden text
 * input instead, so the browser's own "fill out this field" validation still blocks submit and points at the control
 * (hidden and read-only inputs are exempt from constraint validation).
 */
export function FormValue({
  name,
  value,
  required,
}: {
  name?: string;
  value: string;
  required?: boolean;
}) {
  // Without a name there is nothing to post; a required control still needs the validation input.
  if (!required) return name ? <input type="hidden" name={name} value={value} /> : null;
  return (
    <input
      type="text"
      className="x-req"
      name={name}
      value={value}
      required
      tabIndex={-1}
      aria-hidden="true"
      autoComplete="off"
      onChange={() => {}}
    />
  );
}
