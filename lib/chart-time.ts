import { TickMarkType, type Time } from "lightweight-charts";

/** Chart times are UTCTimestamp seconds; we only ever pass numbers. */
function toDate(time: Time): Date {
  return new Date((time as number) * 1000);
}

const crosshairFmt = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const monthFmt = new Intl.DateTimeFormat(undefined, { month: "short" });
const yearFmt = new Intl.DateTimeFormat(undefined, { year: "numeric" });

/** Crosshair label in the viewer's local time (LWC defaults to UTC). */
export function formatCrosshairTime(time: Time): string {
  return crosshairFmt.format(toDate(time));
}

/** Axis tick labels in local time. */
export function formatTickMark(time: Time, type: TickMarkType): string {
  const d = toDate(time);
  switch (type) {
    case TickMarkType.Year:
      return yearFmt.format(d);
    case TickMarkType.Month:
      return monthFmt.format(d);
    case TickMarkType.DayOfMonth:
      return dayFmt.format(d);
    default:
      return timeFmt.format(d);
  }
}
