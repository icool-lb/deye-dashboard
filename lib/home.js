// Home map: approximate floor plans of a system's building, with live tanks, room climate, ACs and lights.
// Layout per system in settings "home_map:<sid>" (editable later from real plans); AMN Solar has a default.
// Coordinates are in metres on a plan of w×h; every room names the devices it shows.
export const DEFAULT_MAPS = {
  "61121121": {
    name: "فيلا AMN",
    floors: [
      { id: "gf", name: "الطابق الأرضي", w: 16, h: 12, rooms: [
        { id: "salon", name: "الصالون", x: 0, y: 0, w: 8, h: 6, lights: [["ew", "100181e95a"], ["ew", "1001da40f4"], ["ew", "10017b0936"]] },
        { id: "living", name: "غرفة الجلوس", x: 8, y: 0, w: 8, h: 6, sensor: "a4b0024035", ac: "9424b82de48c", lights: [["ew", "1001da3fb4"]] },
        { id: "lobby", name: "المدخل والدرج", x: 0, y: 6, w: 7, h: 6, lights: [["ew", "100181e805"], ["ew", "1001da4591"], ["ew", "10014f2d6a"]] },
        { id: "kitchen", name: "المطبخ", x: 7, y: 6, w: 9, h: 6, sensor: "a4b0024032", ac: "502cc6d150a1", lights: [["ew", "10017a7b57"], ["ew", "10017a7aa0"]] },
      ] },
      { id: "f1", name: "الطابق الأول", w: 16, h: 12, rooms: [
        { id: "master", name: "غرفة النوم الرئيسية", x: 0, y: 0, w: 8, h: 6, sensor: "a4b002368c", ac: "9424b82ba742", lights: [["ew", "100181e2a7"]] },
        { id: "hasouna", name: "غرفة حسونة", x: 8, y: 0, w: 8, h: 6, sensor: "a4b002368e", ac: "502cc6c647c2", lights: [["ew", "100181ea8a"]] },
        { id: "hamoudi", name: "غرفة حمودي", x: 8, y: 6, w: 8, h: 6, sensor: "a4b00245cf", ac: "502cc6c5b6ee", lights: [["ew", "100181edc3"]] },
        { id: "f1lobby", name: "الممر والبلكون", x: 0, y: 6, w: 8, h: 6, lights: [["ew", "100181e7be"], ["ew", "100181e81e"], ["ew", "100181e2be"]] },
      ] },
    ],
    tanks: [
      { id: "main", name: "الخزان الرئيسي", dev: "bff849ab5035a67456fu6f" },
      { id: "salon", name: "خزان الصالون", dev: "bf43bfcdd1cc42aa5cfnkk" },
      { id: "roof", name: "خزان السطح", dev: "bfab1344e540b8df27mhhg" },
    ],
    // solar hot-water cylinder: temperature probe + electric backup element on an eWeLink THR316D
    heaters: [{ id: "solar300", name: "قنينة المياه الساخنة 300 لتر (شمسي)", dev: "1001840aa0" }],
  },
};
