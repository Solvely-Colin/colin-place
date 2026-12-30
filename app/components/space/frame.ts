// Where each name sits in the still picture, in the picture's own pixels:
// [wide x, wide y, tall x, tall y] on a 1600x1000 and a 780x1688 frame.
// BloodDrop is the top left corner of its text; the rest are text centres.
export const NAME_AT: Record<string, [number, number, number, number]> = {
  blooddrop: [44, 772, 36, 1456],
  clawdeck: [1346, 786, 644, 1596],
  "aidnd-blood": [462, 142, 148, 292],
  clawos: [198, 278, 150, 68],
  tidebroker: [1252, 90, 680, 340],
  quorum: [1478, 230, 410, 100],
  specit: [126, 662, 668, 44],
  openclaw: [1352, 902, 700, 1048],
};

export const HERO_ID = "blooddrop";
