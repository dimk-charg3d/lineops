/**
 * ============================================================================
 * ГОТОВЫЕ СХЕМЫ ПОЛИГОНА (AIRFIELD PRESETS)
 * ----------------------------------------------------------------------------
 * Стартовые точки для редактора: типовые компоновки перрона, которые можно
 * загрузить одним кликом и доработать под свой аэропорт.
 * Координаты — в условных единицах 0..100 (карта 4000 × 2800 м).
 * ============================================================================
 */

import { AirportConnection, AirportElement } from '../types';

export interface AirfieldPreset {
  id: string;
  label: string;
  description: string;
  elements: AirportElement[];
  connections: AirportConnection[];
}

export const AIRFIELD_PRESETS: AirfieldPreset[] = [
  {
    id: 'TYPICAL',
    label: 'Типовой',
    description: '6 стоянок в линию, ПТО, автопарк и ангар',
    elements: [
      { id: 'CUST-RWY-1', kind: 'RUNWAY', label: 'ВПП 06L/24R', x: 50, y: 12, width: 76, height: 4 },
      { id: 'CUST-TERM-1', kind: 'TERMINAL', label: 'Терминал А', x: 50, y: 26, width: 28, height: 8 },
      { id: 'CUST-PTO-1', kind: 'DUTY_STATION', label: 'ПТО-1', x: 28, y: 64, width: 8, height: 6 },
      { id: 'CUST-PARK-1', kind: 'PARKING', label: 'Автопарк спецтехники', x: 50, y: 68, width: 12, height: 6 },
      { id: 'CUST-HANG-1', kind: 'HANGAR', label: 'Ангар ТОиР', x: 72, y: 64, width: 14, height: 7 },
      { id: 'CUST-ST-1', kind: 'STAND', label: '101', aircraftType: 'Airbus A320-200', x: 18, y: 38, width: 7, height: 5 },
      { id: 'CUST-ST-2', kind: 'STAND', label: '102', aircraftType: 'Boeing 737-800', x: 28, y: 38, width: 7, height: 5 },
      { id: 'CUST-ST-3', kind: 'STAND', label: '103', aircraftType: 'МС-21-300', x: 40, y: 38, width: 7, height: 5 },
      { id: 'CUST-ST-4', kind: 'STAND', label: '104', aircraftType: 'Superjet 100', x: 60, y: 38, width: 7, height: 5 },
      { id: 'CUST-ST-5', kind: 'STAND', label: '105', aircraftType: 'Boeing 777-300ER', x: 72, y: 38, width: 7, height: 5 },
      { id: 'CUST-ST-6', kind: 'STAND', label: '106', aircraftType: 'Airbus A320-200', x: 82, y: 38, width: 7, height: 5 }
    ],
    connections: [
      { id: 'L-1', from: 'CUST-ST-1', to: 'CUST-ST-2', kind: 'ROAD' },
      { id: 'L-2', from: 'CUST-ST-2', to: 'CUST-ST-3', kind: 'ROAD' },
      { id: 'L-3', from: 'CUST-ST-3', to: 'CUST-ST-4', kind: 'ROAD' },
      { id: 'L-4', from: 'CUST-ST-4', to: 'CUST-ST-5', kind: 'ROAD' },
      { id: 'L-5', from: 'CUST-ST-5', to: 'CUST-ST-6', kind: 'ROAD' },
      { id: 'L-6', from: 'CUST-ST-2', to: 'CUST-PTO-1', kind: 'ROAD' },
      { id: 'L-7', from: 'CUST-ST-3', to: 'CUST-PARK-1', kind: 'ROAD' },
      { id: 'L-8', from: 'CUST-ST-4', to: 'CUST-PARK-1', kind: 'ROAD' },
      { id: 'L-9', from: 'CUST-ST-5', to: 'CUST-HANG-1', kind: 'ROAD' },
      { id: 'L-10', from: 'CUST-PTO-1', to: 'CUST-PARK-1', kind: 'ROAD' },
      { id: 'L-11', from: 'CUST-PARK-1', to: 'CUST-HANG-1', kind: 'ROAD' }
    ]
  },
  {
    id: 'HUB',
    label: 'Хаб',
    description: '8 стоянок, два терминала, два ПТО и ангарный комплекс',
    elements: [
      { id: 'HUB-RWY-N', kind: 'RUNWAY', label: 'ВПП 06L/24R', x: 50, y: 10, width: 80, height: 4 },
      { id: 'HUB-RWY-S', kind: 'RUNWAY', label: 'ВПП 06R/24L', x: 50, y: 90, width: 80, height: 4 },
      { id: 'HUB-TERM-N', kind: 'TERMINAL', label: 'Терминал B (Север)', x: 30, y: 22, width: 22, height: 7 },
      { id: 'HUB-TERM-S', kind: 'TERMINAL', label: 'Терминал C (Юг)', x: 70, y: 22, width: 22, height: 7 },
      { id: 'HUB-PTO-1', kind: 'DUTY_STATION', label: 'ПТО-1', x: 25, y: 58, width: 8, height: 6 },
      { id: 'HUB-PTO-2', kind: 'DUTY_STATION', label: 'ПТО-2', x: 75, y: 58, width: 8, height: 6 },
      { id: 'HUB-PARK', kind: 'PARKING', label: 'Автопарк спецтехники', x: 50, y: 72, width: 12, height: 6 },
      { id: 'HUB-HANGAR', kind: 'HANGAR', label: 'Ангарный комплекс', x: 50, y: 50, width: 16, height: 8 },
      { id: 'HUB-ST-1', kind: 'STAND', label: 'N01', aircraftType: 'Airbus A320-200', x: 14, y: 34, width: 7, height: 5 },
      { id: 'HUB-ST-2', kind: 'STAND', label: 'N02', aircraftType: 'Boeing 737-800', x: 24, y: 34, width: 7, height: 5 },
      { id: 'HUB-ST-3', kind: 'STAND', label: 'N03', aircraftType: 'МС-21-300', x: 34, y: 34, width: 7, height: 5 },
      { id: 'HUB-ST-4', kind: 'STAND', label: 'N04', aircraftType: 'Superjet 100', x: 44, y: 34, width: 7, height: 5 },
      { id: 'HUB-ST-5', kind: 'STAND', label: 'S01', aircraftType: 'Boeing 777-300ER', x: 56, y: 34, width: 7, height: 5 },
      { id: 'HUB-ST-6', kind: 'STAND', label: 'S02', aircraftType: 'Airbus A320-200', x: 66, y: 34, width: 7, height: 5 },
      { id: 'HUB-ST-7', kind: 'STAND', label: 'S03', aircraftType: 'Boeing 737-800', x: 76, y: 34, width: 7, height: 5 },
      { id: 'HUB-ST-8', kind: 'STAND', label: 'S04', aircraftType: 'МС-21-300', x: 86, y: 34, width: 7, height: 5 }
    ],
    connections: [
      { id: 'HL-1', from: 'HUB-ST-1', to: 'HUB-ST-2', kind: 'ROAD' },
      { id: 'HL-2', from: 'HUB-ST-2', to: 'HUB-ST-3', kind: 'ROAD' },
      { id: 'HL-3', from: 'HUB-ST-3', to: 'HUB-ST-4', kind: 'ROAD' },
      { id: 'HL-4', from: 'HUB-ST-4', to: 'HUB-ST-5', kind: 'ROAD' },
      { id: 'HL-5', from: 'HUB-ST-5', to: 'HUB-ST-6', kind: 'ROAD' },
      { id: 'HL-6', from: 'HUB-ST-6', to: 'HUB-ST-7', kind: 'ROAD' },
      { id: 'HL-7', from: 'HUB-ST-7', to: 'HUB-ST-8', kind: 'ROAD' },
      { id: 'HL-8', from: 'HUB-ST-2', to: 'HUB-PTO-1', kind: 'ROAD' },
      { id: 'HL-9', from: 'HUB-ST-7', to: 'HUB-PTO-2', kind: 'ROAD' },
      { id: 'HL-10', from: 'HUB-ST-4', to: 'HUB-HANGAR', kind: 'ROAD' },
      { id: 'HL-11', from: 'HUB-ST-5', to: 'HUB-HANGAR', kind: 'ROAD' },
      { id: 'HL-12', from: 'HUB-PTO-1', to: 'HUB-HANGAR', kind: 'ROAD' },
      { id: 'HL-13', from: 'HUB-PTO-2', to: 'HUB-HANGAR', kind: 'ROAD' },
      { id: 'HL-14', from: 'HUB-PTO-1', to: 'HUB-PARK', kind: 'ROAD' },
      { id: 'HL-15', from: 'HUB-PTO-2', to: 'HUB-PARK', kind: 'ROAD' },
      { id: 'HL-16', from: 'HUB-HANGAR', to: 'HUB-PARK', kind: 'ROAD' }
    ]
  },
  {
    id: 'COMPACT',
    label: 'Компактный',
    description: '4 стоянки, один ПТО и автопарк рядом',
    elements: [
      { id: 'CMP-TERM', kind: 'TERMINAL', label: 'Терминал', x: 50, y: 22, width: 22, height: 7 },
      { id: 'CMP-PTO', kind: 'DUTY_STATION', label: 'ПТО-1', x: 35, y: 62, width: 8, height: 6 },
      { id: 'CMP-PARK', kind: 'PARKING', label: 'Автопарк', x: 65, y: 62, width: 9, height: 6 },
      { id: 'CMP-HANG', kind: 'HANGAR', label: 'Ангар ТО', x: 50, y: 78, width: 14, height: 7 },
      { id: 'CMP-ST-1', kind: 'STAND', label: 'C1', aircraftType: 'Airbus A320-200', x: 22, y: 36, width: 7, height: 5 },
      { id: 'CMP-ST-2', kind: 'STAND', label: 'C2', aircraftType: 'Boeing 737-800', x: 40, y: 36, width: 7, height: 5 },
      { id: 'CMP-ST-3', kind: 'STAND', label: 'C3', aircraftType: 'МС-21-300', x: 60, y: 36, width: 7, height: 5 },
      { id: 'CMP-ST-4', kind: 'STAND', label: 'C4', aircraftType: 'Superjet 100', x: 78, y: 36, width: 7, height: 5 }
    ],
    connections: [
      { id: 'CL-1', from: 'CMP-ST-1', to: 'CMP-ST-2', kind: 'ROAD' },
      { id: 'CL-2', from: 'CMP-ST-2', to: 'CMP-ST-3', kind: 'ROAD' },
      { id: 'CL-3', from: 'CMP-ST-3', to: 'CMP-ST-4', kind: 'ROAD' },
      { id: 'CL-4', from: 'CMP-ST-2', to: 'CMP-PTO', kind: 'ROAD' },
      { id: 'CL-5', from: 'CMP-ST-3', to: 'CMP-PARK', kind: 'ROAD' },
      { id: 'CL-6', from: 'CMP-PTO', to: 'CMP-PARK', kind: 'ROAD' },
      { id: 'CL-7', from: 'CMP-PTO', to: 'CMP-HANG', kind: 'ROAD' },
      { id: 'CL-8', from: 'CMP-PARK', to: 'CMP-HANG', kind: 'ROAD' }
    ]
  },
  {
    id: 'LINEAR',
    label: 'Линейный',
    description: '8 стоянок вдоль перрона, ПТО на флангах',
    elements: [
      { id: 'LIN-RWY', kind: 'RUNWAY', label: 'ВПП 07/25', x: 50, y: 10, width: 84, height: 4 },
      { id: 'LIN-PTO-W', kind: 'DUTY_STATION', label: 'ПТО-Запад', x: 24, y: 58, width: 8, height: 6 },
      { id: 'LIN-PARK', kind: 'PARKING', label: 'Автопарк спецтехники', x: 50, y: 65, width: 12, height: 6 },
      { id: 'LIN-PTO-E', kind: 'DUTY_STATION', label: 'ПТО-Восток', x: 76, y: 58, width: 8, height: 6 },
      { id: 'LIN-HANG', kind: 'HANGAR', label: 'Ангар ТОиР', x: 50, y: 82, width: 16, height: 7 },
      { id: 'LIN-ST-1', kind: 'STAND', label: 'L01', aircraftType: 'Airbus A320-200', x: 14, y: 32, width: 7, height: 5 },
      { id: 'LIN-ST-2', kind: 'STAND', label: 'L02', aircraftType: 'Boeing 737-800', x: 24, y: 32, width: 7, height: 5 },
      { id: 'LIN-ST-3', kind: 'STAND', label: 'L03', aircraftType: 'МС-21-300', x: 34, y: 32, width: 7, height: 5 },
      { id: 'LIN-ST-4', kind: 'STAND', label: 'L04', aircraftType: 'Superjet 100', x: 44, y: 32, width: 7, height: 5 },
      { id: 'LIN-ST-5', kind: 'STAND', label: 'L05', aircraftType: 'Airbus A320-200', x: 56, y: 32, width: 7, height: 5 },
      { id: 'LIN-ST-6', kind: 'STAND', label: 'L06', aircraftType: 'Boeing 737-800', x: 66, y: 32, width: 7, height: 5 },
      { id: 'LIN-ST-7', kind: 'STAND', label: 'L07', aircraftType: 'Boeing 777-300ER', x: 76, y: 32, width: 7, height: 5 },
      { id: 'LIN-ST-8', kind: 'STAND', label: 'L08', aircraftType: 'Airbus A320-200', x: 86, y: 32, width: 7, height: 5 }
    ],
    connections: [
      { id: 'LL-1', from: 'LIN-ST-1', to: 'LIN-ST-2', kind: 'ROAD' },
      { id: 'LL-2', from: 'LIN-ST-2', to: 'LIN-ST-3', kind: 'ROAD' },
      { id: 'LL-3', from: 'LIN-ST-3', to: 'LIN-ST-4', kind: 'ROAD' },
      { id: 'LL-4', from: 'LIN-ST-4', to: 'LIN-ST-5', kind: 'ROAD' },
      { id: 'LL-5', from: 'LIN-ST-5', to: 'LIN-ST-6', kind: 'ROAD' },
      { id: 'LL-6', from: 'LIN-ST-6', to: 'LIN-ST-7', kind: 'ROAD' },
      { id: 'LL-7', from: 'LIN-ST-7', to: 'LIN-ST-8', kind: 'ROAD' },
      { id: 'LL-8', from: 'LIN-ST-2', to: 'LIN-PTO-W', kind: 'ROAD' },
      { id: 'LL-9', from: 'LIN-ST-4', to: 'LIN-PARK', kind: 'ROAD' },
      { id: 'LL-10', from: 'LIN-ST-5', to: 'LIN-PARK', kind: 'ROAD' },
      { id: 'LL-11', from: 'LIN-ST-7', to: 'LIN-PTO-E', kind: 'ROAD' },
      { id: 'LL-12', from: 'LIN-PTO-W', to: 'LIN-PARK', kind: 'ROAD' },
      { id: 'LL-13', from: 'LIN-PARK', to: 'LIN-PTO-E', kind: 'ROAD' },
      { id: 'LL-14', from: 'LIN-PARK', to: 'LIN-HANG', kind: 'ROAD' },
      { id: 'LL-15', from: 'LIN-PTO-W', to: 'LIN-HANG', kind: 'ROAD' },
      { id: 'LL-16', from: 'LIN-PTO-E', to: 'LIN-HANG', kind: 'ROAD' }
    ]
  },
  {
    id: 'CROSS_HUB',
    label: 'Крестовой',
    description: 'Стоянки по четырем углам вокруг терминала',
    elements: [
      { id: 'CR-TERM', kind: 'TERMINAL', label: 'Центральный Х-Терминал', x: 50, y: 48, width: 20, height: 12 },
      { id: 'CR-PTO-N', kind: 'DUTY_STATION', label: 'ПТО-Север', x: 50, y: 26, width: 8, height: 6 },
      { id: 'CR-PTO-S', kind: 'DUTY_STATION', label: 'ПТО-Юг', x: 50, y: 70, width: 8, height: 6 },
      { id: 'CR-PARK', kind: 'PARKING', label: 'Автопарк спецтехники', x: 34, y: 48, width: 10, height: 6 },
      { id: 'CR-HANG', kind: 'HANGAR', label: 'Ангар ТОиР', x: 66, y: 48, width: 12, height: 6 },
      { id: 'CR-NW1', kind: 'STAND', label: 'NW-1', aircraftType: 'Airbus A320-200', x: 20, y: 24, width: 7, height: 5 },
      { id: 'CR-NW2', kind: 'STAND', label: 'NW-2', aircraftType: 'Boeing 737-800', x: 30, y: 30, width: 7, height: 5 },
      { id: 'CR-NE1', kind: 'STAND', label: 'NE-1', aircraftType: 'Boeing 777-300ER', x: 80, y: 24, width: 7, height: 5 },
      { id: 'CR-NE2', kind: 'STAND', label: 'NE-2', aircraftType: 'МС-21-300', x: 70, y: 30, width: 7, height: 5 },
      { id: 'CR-SW1', kind: 'STAND', label: 'SW-1', aircraftType: 'Superjet 100', x: 20, y: 72, width: 7, height: 5 },
      { id: 'CR-SW2', kind: 'STAND', label: 'SW-2', aircraftType: 'Airbus A320-200', x: 30, y: 66, width: 7, height: 5 },
      { id: 'CR-SE1', kind: 'STAND', label: 'SE-1', aircraftType: 'Boeing 737-800', x: 80, y: 72, width: 7, height: 5 },
      { id: 'CR-SE2', kind: 'STAND', label: 'SE-2', aircraftType: 'МС-21-300', x: 70, y: 66, width: 7, height: 5 }
    ],
    connections: [
      { id: 'CRL-1', from: 'CR-NW1', to: 'CR-NW2', kind: 'ROAD' },
      { id: 'CRL-2', from: 'CR-NW2', to: 'CR-PTO-N', kind: 'ROAD' },
      { id: 'CRL-3', from: 'CR-PTO-N', to: 'CR-NE2', kind: 'ROAD' },
      { id: 'CRL-4', from: 'CR-NE2', to: 'CR-NE1', kind: 'ROAD' },
      { id: 'CRL-5', from: 'CR-SW1', to: 'CR-SW2', kind: 'ROAD' },
      { id: 'CRL-6', from: 'CR-SW2', to: 'CR-PTO-S', kind: 'ROAD' },
      { id: 'CRL-7', from: 'CR-PTO-S', to: 'CR-SE2', kind: 'ROAD' },
      { id: 'CRL-8', from: 'CR-SE2', to: 'CR-SE1', kind: 'ROAD' },
      { id: 'CRL-9', from: 'CR-PTO-N', to: 'CR-PTO-S', kind: 'ROAD' },
      { id: 'CRL-10', from: 'CR-NW2', to: 'CR-PARK', kind: 'ROAD' },
      { id: 'CRL-11', from: 'CR-SW2', to: 'CR-PARK', kind: 'ROAD' },
      { id: 'CRL-12', from: 'CR-NE2', to: 'CR-HANG', kind: 'ROAD' },
      { id: 'CRL-13', from: 'CR-SE2', to: 'CR-HANG', kind: 'ROAD' },
      { id: 'CRL-14', from: 'CR-PARK', to: 'CR-PTO-S', kind: 'ROAD' },
      { id: 'CRL-15', from: 'CR-HANG', to: 'CR-PTO-S', kind: 'ROAD' }
    ]
  },
  {
    id: 'MRO_CARGO',
    label: 'Грузовой',
    description: '5 стоянок, два ангара и грузовой терминал',
    elements: [
      { id: 'MRO-RWY', kind: 'RUNWAY', label: 'ВПП 06/24 Грузовая', x: 50, y: 10, width: 80, height: 4 },
      { id: 'MRO-HANG-1', kind: 'HANGAR', label: 'Ангар ТОиР №1 (Heavy)', x: 25, y: 44, width: 14, height: 8 },
      { id: 'MRO-HANG-2', kind: 'HANGAR', label: 'Ангар ТОиР №2 (Line)', x: 45, y: 44, width: 14, height: 8 },
      { id: 'MRO-CARGO-T', kind: 'TERMINAL', label: 'Грузовой терминал', x: 75, y: 44, width: 18, height: 8 },
      { id: 'MRO-PTO-1', kind: 'DUTY_STATION', label: 'ПТО-Heavy', x: 30, y: 68, width: 8, height: 6 },
      { id: 'MRO-PARK', kind: 'PARKING', label: 'Автопарк тягачей', x: 50, y: 68, width: 12, height: 6 },
      { id: 'MRO-PTO-2', kind: 'DUTY_STATION', label: 'ПТО-Линейное', x: 70, y: 68, width: 8, height: 6 },
      { id: 'MRO-ST-1', kind: 'STAND', label: 'C-01', aircraftType: 'Boeing 777-300ER', x: 18, y: 24, width: 8, height: 6 },
      { id: 'MRO-ST-2', kind: 'STAND', label: 'C-02', aircraftType: 'Boeing 777-300ER', x: 34, y: 24, width: 8, height: 6 },
      { id: 'MRO-ST-3', kind: 'STAND', label: 'C-03', aircraftType: 'Airbus A320-200', x: 50, y: 24, width: 8, height: 6 },
      { id: 'MRO-ST-4', kind: 'STAND', label: 'C-04', aircraftType: 'Boeing 737-800', x: 66, y: 24, width: 8, height: 6 },
      { id: 'MRO-ST-5', kind: 'STAND', label: 'C-05', aircraftType: 'МС-21-300', x: 82, y: 24, width: 8, height: 6 }
    ],
    connections: [
      { id: 'MRL-1', from: 'MRO-ST-1', to: 'MRO-ST-2', kind: 'ROAD' },
      { id: 'MRL-2', from: 'MRO-ST-2', to: 'MRO-ST-3', kind: 'ROAD' },
      { id: 'MRL-3', from: 'MRO-ST-3', to: 'MRO-ST-4', kind: 'ROAD' },
      { id: 'MRL-4', from: 'MRO-ST-4', to: 'MRO-ST-5', kind: 'ROAD' },
      { id: 'MRL-5', from: 'MRO-ST-1', to: 'MRO-HANG-1', kind: 'ROAD' },
      { id: 'MRL-6', from: 'MRO-ST-2', to: 'MRO-HANG-1', kind: 'ROAD' },
      { id: 'MRL-7', from: 'MRO-ST-3', to: 'MRO-HANG-2', kind: 'ROAD' },
      { id: 'MRL-8', from: 'MRO-ST-4', to: 'MRO-CARGO-T', kind: 'ROAD' },
      { id: 'MRL-9', from: 'MRO-ST-5', to: 'MRO-CARGO-T', kind: 'ROAD' },
      { id: 'MRL-10', from: 'MRO-HANG-1', to: 'MRO-PTO-1', kind: 'ROAD' },
      { id: 'MRL-11', from: 'MRO-HANG-2', to: 'MRO-PARK', kind: 'ROAD' },
      { id: 'MRL-12', from: 'MRO-CARGO-T', to: 'MRO-PTO-2', kind: 'ROAD' },
      { id: 'MRL-13', from: 'MRO-PTO-1', to: 'MRO-PARK', kind: 'ROAD' },
      { id: 'MRL-14', from: 'MRO-PARK', to: 'MRO-PTO-2', kind: 'ROAD' }
    ]
  }
];
