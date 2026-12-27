import type { Metadata } from "next";
import { PublicLayout } from "@/components/PublicLayout";
import { SharedTripView } from "@/components/pages/SharedTripView";
import { createRequestPageMetadata } from "@/lib/seo";

export async function generateMetadata(): Promise<Metadata> {
  const { title } = await createRequestPageMetadata("/", "sharedTrip.pageTitle");
  return { title, robots: { index: false, follow: false, noarchive: true } };
}

export default async function SharedTripPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <PublicLayout>
      <SharedTripView token={token} />
    </PublicLayout>
  );
}
