import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppShell } from "@/components/shell/app-shell";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "AI Fog Vision", template: "%s · AI Fog Vision" },
  description: "Fog and smog visibility assistant: haze removal, lane assistance, object detection and fog severity monitoring.",
};

export const viewport: Viewport = { themeColor: "#f3f3ef" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
      {/* Browser extensions (e.g. Grammarly) inject attributes into <body> before hydration; this only
          ignores attribute mismatches on this one element. */}
      <body suppressHydrationWarning>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
