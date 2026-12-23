import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'examples');
await fs.mkdir(outDir, { recursive: true });

const headers = ['资产编号', '资产名称', '规格型号', '管理部门', '存放地点', '使用人', '购置日期'];
const rows = [
  ['1003050268', '电脑显示屏', 'AOC 24E2H/WW', '德育处', '综合楼109学生社团1', '李老师', '2023-09-01'],
  ['1003047181', '网络交换机', '华为 W626E', '德育处', '综合楼109', '李老师', '2022-08-20'],
  ['1003050269', '教师办公电脑', '联想启天 M450', '教务处', '综合楼203', '王老师', '2023-09-01'],
  ['1003050270', '激光打印机', '惠普 LaserJet 1108', '教务处', '综合楼203', '王老师', '2021-11-15'],
  ['1003050271', '多媒体讲台', '定制钢制', '总务处', '教学楼201', '张老师', '2020-08-30'],
  ['1003050272', '投影仪', '爱普生 CB-X06', '总务处', '教学楼201', '张老师', '2022-03-10'],
  ['1003050273', '学生机', '联想启天 M430', '信息中心', '科技楼302机房', '赵老师', '2023-09-01'],
  ['1003050274', '学生机', '联想启天 M430', '信息中心', '科技楼302机房', '赵老师', '2023-09-01'],
  ['1003050275', '图书架', '钢制六层', '图书馆', '图书馆一层阅览室', '陈老师', '2019-10-12'],
  ['1003050276', '办公桌', '1.4米胡桃木', '校办公室', '综合楼201', '周老师', '2020-05-18'],
  ['1003050277', '空调', '格力 KFR-72LW', '总务处', '综合楼109', '后勤组', '2021-06-25'],
  ['1003050278', '电子白板', '鸿合 HiteVision', '教务处', '教学楼202', '王老师', '2022-09-01'],
  ['1003050279', '服务器', '华为 FusionServer 2288H', '信息中心', '科技楼302机房', '赵老师', '2023-09-01'],
  ['1003050280', '复印机', '理光 MP 2014', '校办公室', '综合楼201', '周老师', '2021-04-12']
];

// 1. 导入模板
{
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows.slice(0, 3)]);
  ws['!cols'] = [{ wch: 16 }, { wch: 18 }, { wch: 26 }, { wch: 12 }, { wch: 24 }, { wch: 10 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, ws, '资产台账');
  XLSX.writeFile(wb, path.join(outDir, '资产台账导入模板.xlsx'));
}

// 2. 带标题行、带空行的完整示例台账（模拟学校实际导出的表格）
{
  const wb = XLSX.utils.book_new();
  const title = ['焦作市宇华实验学校固定资产台账（示例）'];
  const matrix = [
    title,
    [],
    headers,
    ...rows,
    [],
    ['说明：编号列请保持文本格式，避免前导 0 丢失。']
  ];
  const ws = XLSX.utils.aoa_to_sheet(matrix);
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: headers.length - 1 } }];
  ws['!cols'] = [{ wch: 16 }, { wch: 18 }, { wch: 26 }, { wch: 12 }, { wch: 24 }, { wch: 10 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, ws, '固定资产台账');
  const ws2 = XLSX.utils.aoa_to_sheet([
    ['使用说明'],
    ['1. 本文件为演示数据，资产编号 1003050268 与 1003047181 可配合项目 samples 目录中的两张标签照片测试。'],
    ['2. 导入时工具会自动跳过标题行和空行，并识别“资产编号”等列。'],
    ['3. 真实使用时请用学校自己的台账替换本示例。']
  ]);
  ws2['!cols'] = [{ wch: 100 }];
  XLSX.utils.book_append_sheet(wb, ws2, '使用说明');
  XLSX.writeFile(wb, path.join(outDir, '示例学校资产台账.xlsx'));
}

// 3. 一个带标题行、UTF-8 BOM 的 CSV，用于验证 CSV 导入路径
{
  const lines = [
    '学校固定资产台账（CSV示例）',
    '',
    headers.join(','),
    ...rows.slice(0, 5).map(r => r.map(v => /[",]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v).join(','))
  ];
  await fs.writeFile(path.join(outDir, '示例台账_带标题行.csv'), '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');
}

console.log('示例文件已生成到 examples/：');
for (const f of await fs.readdir(outDir)) console.log('  -', f);
