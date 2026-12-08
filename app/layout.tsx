import type { Metadata } from 'next';
import ChunkRecoveryGuard from '@/components/ChunkRecoveryGuard';
import './globals.css';

export const metadata: Metadata = {
  title: 'ESP32 Studio & Case CAD — 3D Circuit Simulator & STL Enclosure Designer',
  description:
    'Interactive 3D ESP32 hardware simulator, code sandbox, and parametric 3D-printable enclosure designer with direct STL export.',
  openGraph: {
    title: 'ESP32 Studio & Case CAD — 3D Circuit Simulator & STL Enclosure Designer',
    description:
      'Interactive 3D ESP32 hardware simulator, code sandbox, and parametric 3D-printable enclosure designer with direct STL export.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ESP32 Studio & Case CAD',
    description:
      'Interactive 3D ESP32 hardware simulator, code sandbox, and parametric 3D-printable enclosure designer with direct STL export.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="th">
      <body
        suppressHydrationWarning
        className="bg-[#F2E8DA] text-[#1C1917] antialiased selection:bg-orange-200 selection:text-orange-950"
      >
        <ChunkRecoveryGuard />
        {children}
      </body>
    </html>
  );
}

