import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[#F2E8DA] text-[#1C1917] p-6 text-center">
      <div className="max-w-md space-y-4">
        <div className="text-4xl font-bold font-display text-[#EA580C]">404</div>
        <h1 className="text-xl font-bold text-stone-900">Page Not Found</h1>
        <p className="text-sm text-stone-600">
          The requested workbench route could not be found. Return to ESP32 Studio to continue designing your circuit and 3D enclosure.
        </p>
        <Link
          href="/"
          className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors"
        >
          Back to ESP32 Studio
        </Link>
      </div>
    </div>
  );
}
