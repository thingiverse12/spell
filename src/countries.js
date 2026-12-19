// Countries shown in the "Land" picker. ALLA = talk to the whole world.

export const COUNTRIES = [
  { code: 'SE', name: 'Sverige', flag: '🇸🇪' },
  { code: 'NO', name: 'Norge', flag: '🇳🇴' },
  { code: 'DK', name: 'Danmark', flag: '🇩🇰' },
  { code: 'FI', name: 'Finland', flag: '🇫🇮' },
  { code: 'DE', name: 'Tyskland', flag: '🇩🇪' },
  { code: 'GB', name: 'Storbritannien', flag: '🇬🇧' },
  { code: 'NL', name: 'Nederländerna', flag: '🇳🇱' },
  { code: 'FR', name: 'Frankrike', flag: '🇫🇷' },
  { code: 'ES', name: 'Spanien', flag: '🇪🇸' },
  { code: 'IT', name: 'Italien', flag: '🇮🇹' },
  { code: 'PL', name: 'Polen', flag: '🇵🇱' },
  { code: 'UA', name: 'Ukraina', flag: '🇺🇦' },
  { code: 'TR', name: 'Turkiet', flag: '🇹🇷' },
  { code: 'US', name: 'USA', flag: '🇺🇸' },
  { code: 'BR', name: 'Brasilien', flag: '🇧🇷' },
  { code: 'ALLA', name: 'Hela världen', flag: '🌍' },
];

export const GENDERS = [
  { id: 'kille', name: 'Kille', emoji: '🧑' },
  { id: 'tjej', name: 'Tjej', emoji: '👩' },
  { id: 'annat', name: 'Annat', emoji: '🦄' },
];

export const WANTS = [
  { id: 'alla', name: 'Alla', emoji: '🌍' },
  { id: 'kille', name: 'Killar', emoji: '🧑' },
  { id: 'tjej', name: 'Tjejer', emoji: '👩' },
];

export const findCountry = (code) =>
  COUNTRIES.find((c) => c.code === code) || COUNTRIES[0];

export const findGender = (id) =>
  GENDERS.find((g) => g.id === id) || GENDERS[0];
