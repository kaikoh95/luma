# Move Luma to another computer

The Constellation owner can move the coordinator to another computer from the Luma app or local dashboard. Only one computer writes at any time. **Never start the old computer again as a second copy.**

A move carries your notes, chats, workflows, files, local Universes with their key and which Universe each thing is in, members and their permissions, device names and rights, saved destinations, timers and settings. It does not carry provider sign-ins, system permissions or device pairings. **Each phone and computer pairs again.** Drafts, unfinished recordings and chats that only one browser holds stay on that device.

To move the website instead, see [Move portal hosts](self-hosting.md#move-hosts).

## Before you start

1. Install the same Luma release on the new computer. It must be empty, with no notes, chats, workflows, goals, schedules or Universes of its own.
2. Link both computers to the same portal account. Without one, [move by backup](#move-without-a-portal-account).
3. Let running tasks finish. Check that notes say **Saved**, and [recover unfinished recordings](notes.md#recover-an-interrupted-recording).
4. If you use the Mac [login helper](mac-login.md), pause it.

## Move

1. **New computer:** open **Constellation → the coordinator's row → Change coordinator**, choose **Bring Luma to this computer**, then **Show this computer’s code**.
2. **Old computer:** open **Constellation → the coordinator's row → Change coordinator**, choose **Continue** and confirm. Enter the new computer’s code and a folder, then choose **Move now**. If backups are on, Luma makes one first. It then writes a folder whose name starts with `luma-move-`, and the old computer stops.
3. Copy that folder to the new computer. It is sealed for that computer.
4. **New computer:** enter the folder and choose **Bring it here**. Quit Luma and open it again.
5. **Old computer:** when it asks which computer stays, choose **The other computer stays**. Open Luma again there if the question does not show. If Luma says that the new computer cannot open some items, read the message before you accept.
6. **New computer:** pair each device again. Under **Change coordinator → Devices to pair again**, match each one to its earlier name with **This is it** so that it gets its permissions back.

Then sign in to your [AI providers](ai.md), grant system permissions, switch [backups](install.md#back-up-luma) on again and check the next run of each schedule.

## Cancel a move

Before the new computer has brought the data in, choose **This computer stays** on the old computer. After that, the move cannot be cancelled. To go back, move again from the new computer to an empty Luma.

## Move without a portal account

1. On the old computer, [switch backups on](install.md#back-up-luma) and keep the recovery key.
2. Open **Constellation → the coordinator's row → Change coordinator**, choose **Continue**, confirm, and use the button below **Move now** that retires this computer. It makes a last backup and the old computer stops writing. Do this **before** you open the backup on the new computer.
3. Copy the backup to the new computer and [open it](install.md#open-a-backup).
4. Pair your devices again. Do not choose **This computer stays** on the old computer.

## A computer that was moved by an earlier version

If Luma says it was moved from a computer, choose **The other computer stays** to change nothing. Choose **This computer stays** only when the other one will not be started again.
