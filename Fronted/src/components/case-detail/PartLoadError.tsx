// Note for one part of the case page whose data could not be loaded. The rest
// of the page stays usable; "Erneut versuchen" reloads only this data.

interface PartLoadErrorProps {
  message: string;
  onRetry: () => void;
  retrying?: boolean;
}

export default function PartLoadError({
  message,
  onRetry,
  retrying = false,
}: PartLoadErrorProps) {
  return (
    <div
      role="alert"
      className="rounded-control border border-danger bg-danger-soft p-4 text-sm text-danger"
    >
      <p>{message}</p>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="mt-2 font-semibold underline disabled:no-underline disabled:opacity-70"
      >
        {retrying ? "Wird geladen …" : "Erneut versuchen"}
      </button>
    </div>
  );
}
