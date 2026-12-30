/**
 * ============================================================================
 * ДАННЫЕ О ПРОЕКТЕ (LineOps)
 * ----------------------------------------------------------------------------
 * Этот файл содержит информацию о проекте и ссылки на материалы,
 * которые отображаются в модальном окне «О проекте» («Ещё» → «О проекте»).
 * ============================================================================
 */

export interface TeamMember {
  name: string;
  role: string;
  responsibility: string;
}

export interface UsefulLink {
  id: string;
  title: string;
  description: string;
  url: string;
  badge?: string;
  primary?: boolean;
}

export const CONTEST_INFO = {
  contestTitle: 'Оперативное ТО воздушных судов',
  track: 'Базовый хаб Шереметьево (SVO)',
  projectTitle: 'LineOps — Умная диспетчеризация оперативного ТО воздушных судов',
  version: '1.827 (commit 71200d7)',
  commitCount: '827+',

  team: [
    {
      name: 'charg3d',
      role: 'Архитектура & Разработка',
      responsibility: 'Архитектура системы, TypeScript/Go-ядро, бэкенд, PWA/Android APK и UI.'
    }
  ] as TeamMember[],

  messageFromTeam: [
    'LineOps — система автоматизированной диспетчеризации оперативного технического обслуживания (ОТО) воздушных судов на перроне с расчётом маршрутов по дорожному графу и контролем 15-минутного норматива.',
    'Верификация ядра: 1274 теста Vitest (143 файла), 244 Go-теста (-race); на контрольных сценариях SVO средний ETA составляет 3.43 мин против 4.8 мин при интуитивном выборе.'
  ],

  links: [
    {
      id: 'portfolio',
      title: 'Портфолио автора',
      description: 'Проекты, инженерные разработки и контакты',
      url: 'https://charg3d.ru/portfolio',
      primary: true
    },
    {
      id: 'github',
      title: 'Исходный код на GitHub',
      description: 'Репозиторий проекта, Go-ядро и тесты',
      url: 'https://github.com/dimk-charg3d/lineops',
      primary: true
    },
    {
      id: 'apk',
      title: 'Скачать Android APK',
      description: 'Мобильное приложение полевого инженера',
      url: 'https://charg3d.ru/lineops/LineOps.apk'
    }
  ] as UsefulLink[]
};
