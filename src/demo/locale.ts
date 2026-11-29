export type DemoLocale = 'en' | 'mr';

interface NavigationLabels {
  overview: string;
  billing: string;
  returns: string;
  inventory: string;
  receiving: string;
  transfers: string;
  activity: string;
  ai: string;
}

const navigationLabels: Record<DemoLocale, NavigationLabels> = {
  en: {
    overview: 'Overview',
    billing: 'Billing',
    returns: 'Returns',
    inventory: 'Inventory',
    receiving: 'Receive stock',
    transfers: 'Transfers',
    activity: 'Activity',
    ai: 'Insights',
  },
  mr: {
    overview: 'आढावा',
    billing: 'बिलिंग',
    returns: 'परतावा',
    inventory: 'साठा',
    receiving: 'साठा प्राप्ती',
    transfers: 'साठा हस्तांतरण',
    activity: 'हालचाली',
    ai: 'विश्लेषण',
  },
};

export function resolveLocale(value: string | null): DemoLocale {
  return value === 'mr' ? 'mr' : 'en';
}

export function getNavigationLabels(locale: DemoLocale): NavigationLabels {
  return navigationLabels[locale];
}