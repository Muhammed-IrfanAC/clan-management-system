import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import PageTitle from "@/components/layout/PageTitle";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// The title is set per page by PageTitle; a `title` here would add a second one.
export const metadata: Metadata = {
  description: "Leadership dashboard of the FC-SLF clan family",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <PageTitle />
        {children}
      </body>
    </html>
  );
}
