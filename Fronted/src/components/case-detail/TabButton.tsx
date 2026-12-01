export default function TabButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`rounded-nav px-7 py-3 text-sm ${active ? "bg-brand-soft font-semibold text-brand" : "text-muted hover:text-ink"}`}
    >
      {label}
    </button>
  );
}
