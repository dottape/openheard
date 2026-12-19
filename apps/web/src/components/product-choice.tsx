import { productChoices, productLabel, type ProductChoice } from "@/lib/products";

export function ProductOptions({ value, onChange }: { value: ProductChoice | null; onChange: (choice: ProductChoice) => void }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-[13px] font-medium">Which releases do you want to hear about?</legend>
      <div className="flex flex-wrap gap-2">
        {productChoices.map((choice) => (
          <label key={choice} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm has-checked:border-foreground has-checked:bg-secondary has-focus-visible:ring-2 has-focus-visible:ring-ring">
            <input type="radio" name="product" required value={choice} checked={value === choice} onChange={() => onChange(choice)} className="size-4 accent-foreground" />
            {productLabel(choice)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
