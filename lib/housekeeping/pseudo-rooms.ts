// ASA offer placeholders imported as RN_100 / RN_200. They are not guest rooms.
export const PSEUDO_ROOM_NUMBERS = ["100", "200"] as const;

export function isPseudoRoomNumber(number: string) {
  return (PSEUDO_ROOM_NUMBERS as readonly string[]).includes(number.trim());
}
