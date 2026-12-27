"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Modal } from "@/components/ui";
import { showToast } from "@/lib/toast";
import { useTripsStore, type TripMember } from "@/store/tripsStore";

interface RemoveMemberDialogProps {
  tripId: string;
  /** Who is about to be removed; `null` keeps the dialog closed. */
  member: TripMember | null;
  onClose: () => void;
  onRemoved?: () => void;
}

/** A removed member comes back only by a new invitation, so every place asks first. */
export function RemoveMemberDialog({ tripId, member, onClose, onRemoved }: RemoveMemberDialogProps) {
  const { t } = useTranslation();
  const removeMember = useTripsStore((s) => s.removeMember);
  const [removing, setRemoving] = useState(false);

  const handleRemove = async () => {
    if (!member || removing) return;
    setRemoving(true);
    try {
      await removeMember(tripId, member.id);
      showToast.success(t("tripWorkspace.group.memberRemoved"));
      onClose();
      onRemoved?.();
    } catch {
      showToast.error(t("tripWorkspace.settings.removeError"));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Modal
      open={!!member}
      onClose={() => { if (!removing) onClose(); }}
      title={t("tripWorkspace.group.confirmRemoveTitle")}
      size="sm"
      footer={
        <>
          <Button type="button" variant="outline" disabled={removing} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" variant="danger" disabled={removing} onClick={() => void handleRemove()}>
            {removing ? t("common.loading") : t("tripWorkspace.group.removeMember")}
          </Button>
        </>
      }
    >
      {t("tripWorkspace.group.confirmRemoveBody", { name: member?.name })}
    </Modal>
  );
}
