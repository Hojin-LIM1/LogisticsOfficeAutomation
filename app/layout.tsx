import type { Metadata, Viewport } from "next";
import "./globals.css";
import { PwaRegistration } from "./PwaRegistration";

export const metadata: Metadata = {
  title: "출퇴근 기록 자동화 보안 v2 | Logistics Office",
  description:
    "수기 출퇴근현황 엑셀 또는 사진 OCR 결과와 CAPS 기록을 병합해 최종 보고서와 검증 리포트를 생성합니다.",
  applicationName: "Logistics Office 출퇴근 자동화 보안 v2",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "출퇴근 자동화",
  },
  formatDetection: {
    telephone: false,
    email: false,
    address: false,
  },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#17324D",
  colorScheme: "light",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <meta name="referrer" content="no-referrer" />
      </head>
      <body>
        <PwaRegistration />
        {children}
      </body>
    </html>
  );
}
