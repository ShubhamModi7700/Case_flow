// State shown to non-managers on the Einstellungen pages (formerly inline in
// pages/Users.tsx; text and look unchanged).
export default function ManagerAccessRequired() {
  return (
    <div className="p-8 xl:px-page-gutter">
      <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-red-700">
        Managerzugriff ist erforderlich.
      </div>
    </div>
  );
}
