export const GENERATED_MEDIA = {
  heroFeast: '/src/assets/images/hero_ethereal_feast_1798281616158.jpg',
  southIndian: '/src/assets/images/cuisine_south_indian_1798281618477.jpg',
  biryaniBowl: '/src/assets/images/cuisine_biryani_bowl_1798281618494.jpg',
  artisanPizza: '/src/assets/images/cuisine_artisan_pizza_1798281619128.jpg',
  northIndian: '/src/assets/images/cuisine_north_indian_1798281620218.jpg',
  trustEmblem: '/src/assets/images/genie_trust_emblem_1798281620474.jpg',
} as const;

export function resolveCuisineArtwork(cuisineOrName: string): string {
  const lower = cuisineOrName.toLowerCase();
  if (lower.includes('south') || lower.includes('dosa') || lower.includes('idli') || lower.includes('udupi')) {
    return GENERATED_MEDIA.southIndian;
  }
  if (lower.includes('biryani') || lower.includes('hyderabadi') || lower.includes('mughlai') || lower.includes('pulao')) {
    return GENERATED_MEDIA.biryaniBowl;
  }
  if (lower.includes('pizza') || lower.includes('italian') || lower.includes('pasta')) {
    return GENERATED_MEDIA.artisanPizza;
  }
  if (lower.includes('north') || lower.includes('punjabi') || lower.includes('paneer') || lower.includes('tandoor')) {
    return GENERATED_MEDIA.northIndian;
  }
  return GENERATED_MEDIA.heroFeast;
}
