"use client";

import { useState } from "react";
import { Copy, Crown, MapPin, MessageSquare, UserMinus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Avatar, Badge, Button, Modal } from "@/components/ui";
import { formatDisplayDate } from "@/lib/dateUtils";
import { showToast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useAuthGate } from "@/hooks/useAuthGate";
import { useAuthStore } from "@/store/authStore";
import { useTripsStore, type TripMember } from "@/store/tripsStore";
import { RemoveMemberDialog } from "./RemoveMemberDialog";
import styles from "./TripGroupView.module.scss";

interface TripMemberProfileModalProps {
  tripId: string;
  member: TripMember | null;
  onClose: () => void;
  /** When omitted, "Message in chat" closes the profile only. */
  onMessageMember?: () => void;
}

export function TripMemberProfileModal({
  tripId,
  member,
  onClose,
  onMessageMember,
}: TripMemberProfileModalProps) {
  const { t, i18n } = useTranslation();
  const { user } = useAuthStore();
  const trip = useTripsStore((s) => s.trips.find((tr) => tr.id === tripId));
  const [removing, setRemoving] = useState<TripMember | null>(null);
  const { ensureAuth, gate } = useAuthGate(
    t("authGate.descGroup")
  );

  const members = trip?.members ?? [];
  const isOrganizer =
    trip?.ownerId === user?.id || members.find((m) => m.id === user?.id)?.role === "organizer";

  const handleCopyMemberEmail = (email: string) => {
    void navigator.clipboard?.writeText(email).then(() => {
      showToast.success(t("tripWorkspace.group.memberEmailCopied"));
    }).catch(() => {
      showToast.error(t("tripWorkspace.group.linkCopyError"));
    });
  };

  const handleRemoveMember = (target: TripMember) => {
    if (!ensureAuth() || !trip) return;
    setRemoving(target);
  };

  const handleMessageMember = () => {
    if (onMessageMember) {
      onMessageMember();
    } else {
      onClose();
    }
  };

  return (
    <>
      <Modal
        open={!!member}
        onClose={onClose}
        size="sm"
        hideCloseButton
        className={styles.memberProfileModal}
        bodyClassName={styles.memberProfileBody}
      >
        {member && (
          <div className={styles.memberProfile}>
            <div className={styles.memberProfileBanner} aria-hidden />
            <button
              type="button"
              className={styles.memberProfileClose}
              onClick={onClose}
              aria-label={t("common.close")}
            >
              <X size={16} />
            </button>

            <div className={styles.memberProfileAvatar}>
              <Avatar src={member.avatar} name={member.name} size="xl" />
            </div>

            <div className={styles.memberProfileIdentity}>
              <div className={styles.memberProfileNameRow}>
                <h2>{member.name}</h2>
                {member.role === "organizer" && (
                  <Badge tone="brand" size="sm">
                    <Crown size={11} aria-hidden />
                    {t("tripWorkspace.participants.organizer")}
                  </Badge>
                )}
              </div>
              <p className={styles.memberProfileEmail}>{member.email}</p>
            </div>

            <div className={styles.memberProfileMeta}>
              {member.location && (
                <span className={styles.memberProfileMetaItem}>
                  <MapPin size={13} aria-hidden />
                  {member.location}
                </span>
              )}
              <span className={styles.memberProfileMetaItem}>
                {t("tripWorkspace.group.memberJoined", {
                  date: formatDisplayDate(member.joinedAt, i18n.language),
                })}
              </span>
            </div>

            {(member.preferences?.dietaryRestrictions || member.preferences?.bringing) && (
              <div className={styles.memberProfileFacts}>
                {member.preferences?.dietaryRestrictions && (
                  <p>
                    <strong>{t("tripWorkspace.group.prefsDiet")}:</strong>{" "}
                    {member.preferences.dietaryRestrictions}
                  </p>
                )}
                {member.preferences?.bringing && (
                  <p>
                    <strong>{t("tripWorkspace.group.prefsBringing")}:</strong>{" "}
                    {member.preferences.bringing}
                  </p>
                )}
              </div>
            )}

            <ul className={styles.memberProfileActions}>
              <li>
                <button type="button" className={styles.memberAction} onClick={handleMessageMember}>
                  <MessageSquare size={16} aria-hidden />
                  {t("tripWorkspace.group.messageMember")}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className={styles.memberAction}
                  onClick={() => handleCopyMemberEmail(member.email)}
                >
                  <Copy size={16} aria-hidden />
                  {t("tripWorkspace.group.copyMemberEmail")}
                </button>
              </li>
              {isOrganizer && member.id !== user?.id && (
                <li>
                  <button
                    type="button"
                    className={cn(styles.memberAction, styles.memberActionDanger)}
                    onClick={() => handleRemoveMember(member)}
                  >
                    <UserMinus size={16} aria-hidden />
                    {t("tripWorkspace.group.removeFromGroup")}
                  </button>
                </li>
              )}
            </ul>
          </div>
        )}
      </Modal>
      <RemoveMemberDialog
        tripId={tripId}
        member={removing}
        onClose={() => setRemoving(null)}
        onRemoved={onClose}
      />
      {gate}
    </>
  );
}
