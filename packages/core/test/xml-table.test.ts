// RIS XML tables (UVP-G Anhang 1): the same cell text as the Python core (tests/test_xml.py).
import { describe, expect, it } from 'vitest'
import { lawBlocks } from '../src/runtime/xmlparse.ts'

const XML = `<?xml version="1.0" encoding="utf-8"?><risdok xmlns="http://www.bka.gv.at"><nutzdaten>
<abschnitt><ueberschrift typ="titel">Text</ueberschrift><table>
<tr><td><absatz typ="tabtext"><nbsp /></absatz></td><td><absatz>UVP</absatz></td>
<td colspan="2"><absatz>UVP im vereinfachten Verfahren</absatz></td></tr>
<tr><td><absatz>Z 1</absatz></td><td><liste><erlliste>
<listelem><symbol stellen="2">a)</symbol>Deponien;</listelem>
<listelem><symbol stellen="2">b)</symbol>Anlagen;</listelem></erlliste></liste></td>
<td><absatz>eins</absatz><absatz>zwei</absatz></td><td>x</td></tr>
</table></abschnitt></nutzdaten></risdok>`

describe('RIS XML tables', () => {
  it('keeps the lines of a cell and pads a colspan', () => {
    expect(lawBlocks(XML)[0].map((b) => b.text)).toEqual([
      ' │ UVP │ UVP im vereinfachten Verfahren │ ',
      'Z 1 │ a) Deponien;\nb) Anlagen; │ eins\nzwei │ x'
    ])
  })
})
