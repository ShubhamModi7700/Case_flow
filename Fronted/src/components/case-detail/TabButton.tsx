export default function TabButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`rounded-nav px-4 py-3 text-sm font-medium ${active ? "bg-brand-soft text-brand" : "text-muted hover:text-ink"}`}
    >
      {label}
    </button>
  );
}
