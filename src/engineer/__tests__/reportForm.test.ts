/** Заявка голосом: стоянка и борт подхватываются из сказанного */
import { describe, expect, it } from 'vitest';
import { sourceFromReporter, standFromText, tailFromText } from '../ReportForm';

const stands = [{ id: 'S104', label: '104' }, { id: 'S10', label: '10' }, { id: 'S16A', label: '16А' }, { id: 'S16', label: '16' }];

describe('заявка голосом', () => {
  it('стоянка из фразы: точное совпадение номера, буква после числа', () => {
    expect(standFromText('Стоянка 104, течь масла под левым двигателем', stands)).toBe('S104');
    expect(standFromText('на 10 стоянке не открывается люк', stands)).toBe('S10');
    expect(standFromText('стоянка 16 а, лопнула шина', stands)).toBe('S16A');
    expect(standFromText('стоянка 16, лопнула шина', stands)).toBe('S16');
    expect(standFromText('течь масла, номер не помню', stands)).toBeNull();
  });
  it('бортовой номер из фразы', () => {
    expect(tailFromText('борт RA-73001 течь')).toBe('RA-73001');
    expect(tailFromText('борт ра 73001 течь')).toBe('RA-73001');
    expect(tailFromText('стоянка 104')).toBeNull();
  });

  it('кто сообщает — своими словами, источник выводится сам', () => {
    expect(sourceFromReporter('КВС рейса SU1402')).toBe('PILOT');
    expect(sourceFromReporter('второй пилот')).toBe('PILOT');
    expect(sourceFromReporter('Старший бортпроводник')).toBe('CABIN_CREW');
    expect(sourceFromReporter('ЦУП, сменный')).toBe('OCC');
    expect(sourceFromReporter('техник перрона')).toBe('GROUND_STAFF');
    expect(sourceFromReporter('')).toBe('GROUND_STAFF');
  });
});
