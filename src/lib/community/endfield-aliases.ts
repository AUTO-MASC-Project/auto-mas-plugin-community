/*
Alias data from Priestess-bot (via Better-MAS-Tools d6de12d).
MIT License

Copyright (c) 2026 Billtranscend

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

export const endfieldAliases: {
  operators: Record<string, { aliases: string[]; weapon?: string }>
  weapons: Record<string, string[]>
} = {
  "operators": {
    "管理员": {
      "aliases": [
        "男管",
        "女管",
        "Endmin",
        "Endministrator",
        "企鹅",
        "小企鹅",
        "咕咕嘎嘎",
        "虎鲸",
        "黑面煞",
        "假面滑索侠",
        "怪盗假面",
        "天空骑士",
        "黑骑士",
        "源石的孩子",
        "管理员A",
        "管理员B",
        "Penguinistrator"
      ],
      "weapon": "宏愿"
    },
    "余烬": {
      "aliases": [
        "Ember",
        "阿兹瑞拉",
        "大运"
      ],
      "weapon": "大雷斑"
    },
    "洁尔佩塔": {
      "aliases": [
        "洁哥",
        "终末地洁哥",
        "异格洁哥",
        "洁尔",
        "jept",
        "Gilberta",
        "安洁莉娜",
        "杰哥",
        "信使小姐"
      ],
      "weapon": "使命必达"
    },
    "黎风": {
      "aliases": [
        "轻岳",
        "单岳",
        "Lifeng",
        "黎小弟",
        "庄天风",
        "黎风大小姐"
      ],
      "weapon": "负山"
    },
    "莱万汀": {
      "aliases": [
        "莱万",
        "莱瓦汀",
        "lwt",
        "Laevatain",
        "42",
        "42姐",
        "42奶奶",
        "史尔特尔",
        "奶奶"
      ],
      "weapon": "熔铸火焰"
    },
    "伊冯": {
      "aliases": [
        "超级迭代人",
        "Yvonne",
        "奶龙",
        "粉色奶龙"
      ],
      "weapon": "艺术暴君"
    },
    "艾尔黛拉": {
      "aliases": [
        "小羊",
        "黛拉",
        "Ardelia",
        "羊",
        "艾雅法拉"
      ],
      "weapon": "沧溟星梦"
    },
    "别礼": {
      "aliases": [
        "Last Rite",
        "LastRite",
        "阿德尔海德",
        "贪吃鬼",
        "迷糊大王"
      ],
      "weapon": "赫拉芬格"
    },
    "汤汤": {
      "aliases": [
        "大当家",
        "二姑娘",
        "白虎",
        "Soupsoup",
        "Tangtang",
        "哈基汤",
        "小猫崽子",
        "欠揍的小猫崽子",
        "姑奶奶",
        "小白虎"
      ],
      "weapon": "落草"
    },
    "洛茜": {
      "aliases": [
        "小红帽",
        "红骑士",
        "Teensy Weensy",
        "Rossi",
        "狼妹",
        "洛茜娜"
      ],
      "weapon": "狼之绯"
    },
    "骏卫": {
      "aliases": [
        "小爷子",
        "Pogranichnik",
        "赫尔森",
        "POG",
        "老爷子",
        "鹰精"
      ],
      "weapon": "不知归"
    },
    "庄方宜": {
      "aliases": [
        "小庄",
        "阿庄",
        "庄天师",
        "庄管代",
        "庄姐姐",
        "大葱姐",
        "zfy",
        "Zhuang Fangyi",
        "ZhuangFangyi",
        "窜天雷",
        "窜天雷天师",
        "庄大葱",
        "庄姐",
        "大葱"
      ],
      "weapon": "孤舟"
    },
    "弭弗": {
      "aliases": [
        "弥弗",
        "弭队",
        "弭弗姐",
        "Mifu",
        "Mi Fu",
        "红脸婆",
        "煞星",
        "弥弗姐"
      ],
      "weapon": "赤缨"
    },
    "诀": {
      "aliases": [
        "小鸟",
        "荔枝盐",
        "Arcane",
        "李织烟",
        "织烟",
        "烧鸟",
        "骚鸟",
        "决",
        "李老师",
        "lzy"
      ],
      "weapon": "四二式·肃阵"
    },
    "卡缪": {
      "aliases": [
        "血魔小君",
        "Camille",
        "卡缪·亚尔诺"
      ],
      "weapon": "镀红祝福"
    },
    "提弗洛斯": {
      "aliases": [
        "提丰",
        "小提丰",
        "提丰再旅者",
        "提弗",
        "Typhoeus",
        "呼呼呼",
        "小台风",
        "提丰妈妈",
        "799",
        "提小妹"
      ],
      "weapon": "寒夜幽影"
    },
    "梨诺": {
      "aliases": [
        "Liino",
        "小偶像",
        "两角初华",
        "魔族佬偶像"
      ],
      "weapon": "曜夜的首演"
    },
    "佩丽卡": {
      "aliases": [
        "plk",
        "小鹈鹕",
        "白面书生",
        "Perlica",
        "鹈鹕",
        "佩里卡"
      ]
    },
    "陈千语": {
      "aliases": [
        "小陈",
        "千语",
        "小青龙",
        "cqy",
        "Chen Qianyu",
        "ChenQianyu",
        "啥子",
        "啥龙",
        "傻龙",
        "傻子陈",
        "陈干活",
        "迷糊小陈",
        "Dragon Dia"
      ]
    },
    "狼卫": {
      "aliases": [
        "Wulfgard",
        "卡特洛"
      ]
    },
    "弧光": {
      "aliases": [
        "Arclight",
        "弧光作战",
        "伊库特",
        "Ekut"
      ]
    },
    "赛希": {
      "aliases": [
        "Xaihi",
        "塞希",
        "塞西",
        "赛西",
        "塞拉菲娜",
        "修女赛希"
      ]
    },
    "艾维文娜": {
      "aliases": [
        "电兔",
        "艾维",
        "Avywenna",
        "电兔大人",
        "兰珀",
        "艾维纹娜"
      ]
    },
    "昼雪": {
      "aliases": [
        "Snowshine",
        "极光",
        "艾尔温"
      ]
    },
    "大潘": {
      "aliases": [
        "熊猫",
        "潘工",
        "潘天师",
        "sofree",
        "Da Pan",
        "DaPan",
        "扫福瑞",
        "潘叔",
        "潘远"
      ]
    },
    "阿列什": {
      "aliases": [
        "钓鱼佬",
        "Alesh",
        "小浣熊"
      ],
      "weapon": "逐鳞3.0"
    },
    "噗切娜": {
      "aliases": [
        "Purrchena",
        "大菲林",
        "胖猫",
        "罗莎琳"
      ],
      "weapon": "点心时刻"
    },
    "秋栗": {
      "aliases": [
        "秋栗糕",
        "Akekuri",
        "斯波红叶",
        "红叶",
        "元气小狗"
      ]
    },
    "卡契尔": {
      "aliases": [
        "Catcher",
        "鲁伊"
      ]
    },
    "埃特拉": {
      "aliases": [
        "Estella",
        "埃特拉小猫"
      ]
    },
    "萤石": {
      "aliases": [
        "Fluorite",
        "嘉维尔",
        "尤贝尔",
        "蛇蛇",
        "萤法师",
        "维若娜",
        "Sneg"
      ]
    },
    "安塔尔": {
      "aliases": [
        "12F",
        "太子爷",
        "Antal"
      ]
    }
  },
  "weapons": {
    "宏愿": [],
    "大雷斑": [
      "雷斑"
    ],
    "使命必达": [],
    "负山": [],
    "熔铸火焰": [
      "熔铸"
    ],
    "艺术暴君": [
      "暴君"
    ],
    "沧溟星梦": [
      "沧溟"
    ],
    "赫拉芬格": [
      "赫拉"
    ],
    "落草": [],
    "狼之绯": [
      "狼绯"
    ],
    "不知归": [],
    "孤舟": [],
    "赤缨": [],
    "四二式·肃阵": [
      "四二式肃阵",
      "42式肃阵",
      "42式",
      "肃阵"
    ],
    "镀红祝福": [
      "镀红"
    ],
    "寒夜幽影": [
      "寒夜"
    ],
    "曜夜的首演": [
      "曜夜首演",
      "首演"
    ],
    "逐鳞3.0": [
      "逐鳞",
      "逐鳞3",
      "逐鳞三"
    ],
    "点心时刻": [
      "叉子",
      "点心"
    ],
    "灯火使命": [
      "钻头",
      "大钻头",
      "雷霆大钻头",
      "灯火"
    ],
    "热熔切割器": [
      "热熔",
      "切割器"
    ],
    "J.E.T.": [
      "JET"
    ],
    "作品：蚀迹": [
      "蚀迹",
      "作品蚀迹"
    ],
    "作品：众生": [
      "众生",
      "作品众生"
    ],
    "钢铁余音": [
      "钢铁"
    ],
    "骑士精神": [
      "骑士"
    ],
    "爆破单元": [
      "爆破"
    ],
    "迷失荒野": [
      "迷失"
    ],
    "O.B.J.轻芒": [
      "轻芒",
      "OBJ轻芒"
    ],
    "O.B.J.重荷": [
      "重荷",
      "OBJ重荷"
    ],
    "O.B.J.术识": [
      "术识",
      "OBJ术识"
    ],
    "O.B.J.迅极": [
      "迅极",
      "OBJ迅极"
    ],
    "O.B.J.尖峰": [
      "尖峰",
      "OBJ尖峰"
    ],
    "破碎君王": [
      "君王",
      "碎王"
    ],
    "显赫声名": [
      "显赫"
    ],
    "嵌合正义": [
      "嵌合"
    ],
    "布道自由": [
      "布道"
    ],
    "全自动骇新星": [
      "骇新星"
    ]
  }
}
