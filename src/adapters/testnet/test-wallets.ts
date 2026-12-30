// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test wallets' public side: for each, accounts 0–3 with the account
// public key (CIP-1852 m/1852'/1815'/a', public key ‖ chain code) and the
// testnet stake address. No recovery phrase and no private key: those stay
// in test-wallet/. Written by scripts/test-wallets.mjs; do not edit by hand.

export type TestWalletAccount = { index: number; accountPublicKeyHex: string; rewardAddress: string };

export type TestWallet = {
  id: string;
  name: string;
  color: string;
  description: string;
  /** How many accounts the wallet uses; the rest are derivable but empty. */
  accountsInUse: number;
  accounts: readonly TestWalletAccount[];
};

export const TEST_WALLETS: readonly TestWallet[] = [
  {
    "id": "alice",
    "name": "Alice",
    "color": "#72bbec",
    "description": "Everyday wallet: two stake accounts, both delegated, ADA and a few tokens on receive and change addresses.",
    "accountsInUse": 2,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "0cffabd6c925ae1e16f5f67d6970788785aba0999c43a6606e33484fe6c9299cc632c9084d4011e2b0f0b883fe0b12926d78ba7de8e4ee4a5656b55d03fe6c8a",
        "rewardAddress": "stake_test1uz272ju5s629u27wzc4qk3gcam2nfkuqhdsnrtarl8smhts9kfps3"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "55d084415097e30e918f6453d5a851730066ece54c661f04e0af0203538a21a8da509fdd184964b0603c4ccf3c9435bd55df14b8851e4df44196cf7907075129",
        "rewardAddress": "stake_test1uqtpnml6x54jy2ct724qx4uqs7674g9lhstqx5z8scattkq5pvvrh"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "74819e7fbd54b5dc28933b7df6119d08229f2f20d25280a8914bd807c51131bd3b981f3b632b1b3385cd1d2e75f33ba6c8729019c90ceaccea404d13806d2249",
        "rewardAddress": "stake_test1uru03n0fgdqr8egwektuwweej2md7spf2yd2dqnvlf76k7q3p6fwr"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "4081628396e388b898f53434faa60bc0b6b1e27ce9e0f7f95245fe2c47b55c1e486635403bcd78f28abdd8683821c699974165612ef9a04e06b59f768a644aac",
        "rewardAddress": "stake_test1uqvemg6umgypup5hfrz3gt7y9n34w9d8cxys77hf0vpyuncrv4u4n"
      }
    ]
  },
  {
    "id": "bob",
    "name": "Bob",
    "color": "#6fd3a2",
    "description": "NFT collector: twenty NFTs on twenty addresses, and one hidden at address 57.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "d263206d9f2f271c9244288b587b463884da36d527dd6a6bc5e72702ccddf374b74109d691a57fb6499aabdfbff7d9da037e67b7ce62c9e3bb2a9266395f40c2",
        "rewardAddress": "stake_test1up8xvrmeeepzr4f29hpynk5j2yft86jxhj46nnjgza86xkqmjgl8l"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "843e5d6ada23edd6d1bfe3895f278d2429988f6790fff41e935c66fae0e77308377b030f5db27dcfd746f0a4cc63821bb98f95148654c917aea320acc32d1b00",
        "rewardAddress": "stake_test1uq7lyqjun0htuv09y853q8uqz3jg0txwdyugcncz04r036quf4pne"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "a53267190bbc0e46c4ca2c8ef178c957893b6484e510a51dfde1df6281edb857e3b03bce3bebd03d41294fa1bc7148932594d0ebd860113408938024e86ad6f8",
        "rewardAddress": "stake_test1upx5kt4q5dyk6zktknh7jmd0m9xyjpdst99rr2yguqsx4gqxqw8xy"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "11fc39c462905eae1fd57b868e1d8547ba1eaa88a50c967ce13b791fdfa22b5c2251d479fabced548dd5d72b48c45e5e99056add3d97f1a409c48b920c60c2d6",
        "rewardAddress": "stake_test1uz7j4ud5t2hsrh9szj46l3t8k73xflqgcauj33f2qfzw76gc9yp87"
      }
    ]
  },
  {
    "id": "carol",
    "name": "Carol",
    "color": "#efb38c",
    "description": "Enterprise addresses: funds with no stake part, one hidden at enterprise index 33.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "9baf55b7872f6493fb4f1e84f48ff8aefe5ac8c9731c748b6d8dc3ca60b7c4421798d2abb98f47c577bc435e404c8ff4253ebddd16078c928bb4077866457df9",
        "rewardAddress": "stake_test1uq3z9y9d8rxsk29rm585ggnrzlaxg7kdsytd9w2ne4wwx2cjesc0s"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "5fb16c112780023b050a1fa572a6687ba443f8b6214bf00a4b0f6e8066ded68020cee70b3617f135a276cc4bb8bbe36b5b8e18f7ff998b21f05e5d18c2dc5787",
        "rewardAddress": "stake_test1upwdrv052vpa3y83ufx35c3qtn55elqdcppu63007uy3zds36pudp"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "fd7f890ddf880e5fb978b31771cb2530e690959fcad648907245979150b260d49bf7d413c9aa15ce56f1ad49e211c0554777a60044b343f19f13f0a1f8de458d",
        "rewardAddress": "stake_test1urkhmqwkycfq7cgjdyza4rn7e2zadw3alv734tgjn3mnu4qmusquq"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "be8163e2489648b1094fb4f1be8b36815e5b036f04ff810d2994b6513a49e5303343894696d3ec04da4e867cb824829d338bbcf10e0ac59e0c9571880e658c05",
        "rewardAddress": "stake_test1urpqlv9twntnplsa5e25sm3p69k48xn6yjthte5smmtsw9cf3l0v2"
      }
    ]
  },
  {
    "id": "dave",
    "name": "Dave",
    "color": "#c6a4f2",
    "description": "Brand new: nothing on chain yet.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "b61e126653592bd2f9a78ca8d7ac05681b46754b800e06accda31ee4c83e4a69afa65c19acb511a145ba24d542d0481dfdc692bc3f7f78c49a0c3a108f092979",
        "rewardAddress": "stake_test1urce3333y3ugm66tn5zwm30mq7afvkqzn4ccym2lzjuukgcpskcqs"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "abb483569b5cb9ac94dc5af0f511a09f86e484078ba34f7af78ff2077de355e7ae988826af5dd4d8549aebddd7f2dd8d85dc9e906207c6ce5cac0b530109cb9c",
        "rewardAddress": "stake_test1updpmjfm0d8jfra9xq2le0v8lp8afwfvquyprjdsz80gw8cxkhku7"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "b052d0e762740d61f62ac08dcd186d6e7a7d24591a3d767e219060e138879c0d2fa8b759bff8aa80e3f9bb8adf9da240e099e070061d53ed33be7b305a8523c3",
        "rewardAddress": "stake_test1ur5s9gluf2xhqfae979fk6d8ud9vjvyy58rt0g225l32jws4y8xv3"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "be99174b888e49a49acf74c7f5876ff59cd06ab586838d07a13a67b003355e3146466b0b49100257499a3e7d2e3f8945c4c2eef5e9e9c3222b16d08c728d87f2",
        "rewardAddress": "stake_test1uzpd5t0mjjff7ucm8mrpg4hjqxlrw6ahv76ezrxy4hpyfpg9y22xg"
      }
    ]
  },
  {
    "id": "erin",
    "name": "Erin",
    "color": "#f08a9c",
    "description": "Four stake accounts in four pools, and the gap-limit edge cases: gaps of 19 and 20, a used-then-emptied address.",
    "accountsInUse": 4,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "40d7f4626da47db561895bdb6ce1e7bbfa8fdefb09f8f723b3334de6aee4c9a030d37d93cf7461895fb6959b8b043c6492b08f0d8dd4b2e310d30be724a4568e",
        "rewardAddress": "stake_test1uqpuujlq5w7w5dvl5z20n2a4l9jlfz8cw4yf50m5y0wtvwqxmfq57"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "751784683bc112dde3c11e907f2a0a393e26c0f9e578b797df49da0b7bca96af1272c378f535b0ba06f7d4d6c5ffc20b798680f17c27a6dc0dc7a274ec051d59",
        "rewardAddress": "stake_test1urxy3u5f2ek5f0sxnaadf2k409th4n0u6usvynyzr8aak5qwqdv4r"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "9be5c161c2e1bdf0fa315cefdbda2cde4e792ba8c1752ed4ff98e7e2e40a6bd9bc002411b5785a8607081a4f43992250124f8c08ea019ca820138c43acbdc64d",
        "rewardAddress": "stake_test1uqa2z7yp8u034nxcasvuf2csnxl5jmlzdz94cjeuqqkuhuq3989ug"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "6e54f49aa692dfa1aff03a80689e275a7d9db0df6ca0212ca4bee6aea270cb1d56e47d6f04011d1bbd41df96bf36c391f8e5efe8bddd1d0587dc56e077c130bc",
        "rewardAddress": "stake_test1urpgxtq4z0acnkqdadlm00jypr6y7uatqkgeex92j736y7s0wf876"
      }
    ]
  },
  {
    "id": "frank",
    "name": "Frank",
    "color": "#e6d27a",
    "description": "Hides funds deep: receive addresses 50 and 99, change 75, enterprise 99.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "4373009c1d8e09c79b123fc526d36c94156f9602f8ad5495e00ff9189d39e5138b374d83263e2c200d785e09ec3118455d41fac5c338b6a0cba7819073256c87",
        "rewardAddress": "stake_test1uzqzzf4juvmzm6hpnjgp7klnl9tjzk8y786fv02zs7aaefgtfu4wh"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "38e90699108edf7248893dd8a17539f0f2b43bc214af7430e5cb569d6ff46f59147e2652d4f3ac437a57b4cdc83753a7185e9c237d93ff2ab5c15975afdc5df9",
        "rewardAddress": "stake_test1uzkmakq7qrv2xgyzdk9y59undwj09ds7ecvyuqkkl6pn0dsfu2f34"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "67804bac587ff8591cb6155e132cbc4c67efc97b0406ad4a0974876e73398fa5488ed285f8afda209a9f11dd231c7cd1690b223c83e54b9ef37feb1e4f4adf47",
        "rewardAddress": "stake_test1uqn7509a269gexzn65sh7v3y4kc424ne2l03prelzwr6vfc43v0fr"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "0bec354c91c68683e88bf1ad337b989d63a1d3421df2c6ba69f5559d6e82b6de0afb7383bf6d220abcd0488f4454dcd6facda0f326f224bfbb0af3cf409a489c",
        "rewardAddress": "stake_test1up7lg7ekaemgcvzktcw3dpcq8z3gzhlpqz630nvr4pvyjwg90zasa"
      }
    ]
  },
  {
    "id": "grace",
    "name": "Grace",
    "color": "#9fd8ff",
    "description": "Freelancer: paid by several people in ada and DRIP over two weeks; pays rent weekly; savings in account 1.",
    "accountsInUse": 2,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "a96f2565c3087b669ae11e601ad28ed0aea3769abb66355be2c88b055122a53c00822b6b41c91418116f374347f04631273a8deae15c1f7028fb35fbf4205c4e",
        "rewardAddress": "stake_test1up43xv7ylswv8d00kgp084hvhx0vw0psy6rhp6grwmfrhtq8ghpsk"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "41d6ccc0456a5d4a270e55f06c2af99ec06d29adae575e189b5f78cff664cf9b0c16a6a6306db0bf23488b58355f1a884ec95cd1f622911543a48e8ab4260590",
        "rewardAddress": "stake_test1uzexhxh6g67evjjm2vu0752repn8f4awkgmf8wx849njths2xdy2g"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "e4c93cf7b23f4af415b01ced0b1e5aa3c4a61eb7409b6bdd4c1e5ddf41e8ba4fcaae30012685d77f0e41f95987ef307f424d3102990979bbc85b9f6e99582cb4",
        "rewardAddress": "stake_test1ur7kflgg486zkus997nyva7737j6a6pnxfkrsqgwkkjscgcwhfzt7"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "7522d87d0331c3c195efe6cb28a751172ae728b26cd193ec35e8f684217afc246656e745d6ba1413053d8a43f4f12793c4ea4f59ea6e2d06ad5680b2ddef3411",
        "rewardAddress": "stake_test1uz05jngt7ehwpsg2vku22tyvzhgmx748nw64yd2qt7tr47chgl5k5"
      }
    ]
  },
  {
    "id": "heidi",
    "name": "Heidi",
    "color": "#ff9fc6",
    "description": "Café: many small payments coming in, a daily float, a weekly sweep to the supplier.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "0816788fed3dfab50dbd59af14e383c0d2829145f082645207dbe704162a89f71a0f12c9d547c176d18f98ed8bbbb00983446f5d343996ac92f728d1eb7ad2c8",
        "rewardAddress": "stake_test1upxkrtz096lxj6lmpmztk8sj3wlt5c5z2um5n60jqr9hgcgvmrl8g"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "7f6e064a0c01a3f1c8359097c23c12a17391f204c70af5c9e286423a5155203061325d4d3529815f61dbbe4f2df3e3a484d7a4aba0162183fd9c39ca56f2c616",
        "rewardAddress": "stake_test1uqvj62t7g504mampxk2dk7pezqktc39xw9mc9mlla9ztsdsr9prcy"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "0f938bb894425178d91ac4f39af473d85b83a6ee8f4c09d1e798b36fdf58d1b4792b13ad0844133c1906489651806000c818e52d41b78adf91026201052fae2d",
        "rewardAddress": "stake_test1upnu0wehh9z2mpfnwh8z43zrg6qm59qudvpaj5nr5532z7gkuad55"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "fe3576ff5c2ac51be2ec986bb031fdf641f7aba21385f6ad3a4b8479cf073409128b9e8bac1f0b01ad141cde7e3a32956226477f77d35f79d4ddb95331e2fc07",
        "rewardAddress": "stake_test1uz0cuzypzzpr9l327nlnklu24q5nxgdmzdzqx6qupvur4ls8hn90u"
      }
    ]
  },
  {
    "id": "ivan",
    "name": "Ivan",
    "color": "#b6e37a",
    "description": "Token trader: minted his own IVN token, trades DRIP, PLOT and IVN with the others.",
    "accountsInUse": 1,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "cd3f7ee968bf82c5e8810fe73171ab2fdf305d2e4e4ef2a7e39e495cdbfa9ae7e93119506bdf2c8cb5544748bf572fdd58db81d44868c45f13a6be19200323a6",
        "rewardAddress": "stake_test1upsswasmmtp7g3cslxwhjfhhgd8ayj9kyqr5x2kwnvm8gsgnsrfnp"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "56f01686b880485c69b6075023c58c2832525b0ee3a5f9139c74287eecadaf563645a6171bb473f905b7985edf511c18db0e66b56b6c9f23d434a0cd08c8d306",
        "rewardAddress": "stake_test1uqsca3m69722s8ujkjrtlf556nau37adx8a4ncdm0kkctmgz25nm7"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "62b18a921465b473d0ebbe8f98e58cd18e74b83415f4dabe6926d1b6e9c61c3cc0ac4fc9395bd479d18e250a21ce026c095ad35460bc7b4a07d6822346d844bf",
        "rewardAddress": "stake_test1uzqp5yw8jfekp6m72pjxx59wa3x7q7u6wrw7qm538cxl46c3lre7c"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "5b91ac797c04242c0694596584455dc6edf1362526043c82cdbd0dcc8c3be38de034624de332e819a452607513af0acad342ab0a31367f17f0d725e72760874e",
        "rewardAddress": "stake_test1upn0939zzj5vqahaufya0lgj3hwtsflg0k3mazprzyhx6sg53mh6v"
      }
    ]
  },
  {
    "id": "judy",
    "name": "Judy",
    "color": "#d0b3ff",
    "description": "Saver: a cold wallet that only receives, on enterprise addresses, once a week.",
    "accountsInUse": 2,
    "accounts": [
      {
        "index": 0,
        "accountPublicKeyHex": "1a276850e0b6916f2926ff88ec6fb132cb5de38bc9eddec4be0c22db731cdf1a299a331f8a6e1db157404d0ed71fdbf61f14a2ba18426c807619f7be17f5cf18",
        "rewardAddress": "stake_test1uqfl3f0pe7kyufpfchgzjsju0syaguqw6juxsxw2xmu62dcz6kcdc"
      },
      {
        "index": 1,
        "accountPublicKeyHex": "4fbb41ed44b03d1a39942546eec4446ecb4850c2460f8d5b1b9c20828f16b6ff75af60b1e0d9299c1412d728b9a5a9df8e4947cdc9593eb14f7831d8fdec0855",
        "rewardAddress": "stake_test1urvsedpg7wjkh56n2vl0a5k3t3funvs6s8nvsdfwa0vw3egw3k0t7"
      },
      {
        "index": 2,
        "accountPublicKeyHex": "c5dfa73ba153c84fef4f1588df55ebfea2aaa9f50257f05e119789252aacc785db63fc56fc0ffdbc1c478a08a84370d33b5b31a9a043e8a631405ab6f4eabb33",
        "rewardAddress": "stake_test1ur9czy55cra50eft8tude2w4ljk8g3av5v4ymmjqqzg8eccmpr68j"
      },
      {
        "index": 3,
        "accountPublicKeyHex": "397273003f525f2e1c2c1c843440d61a3f095d371242fa6080f83750027c9a09a66a7f2e9b7d446d3ad7b275d2f2b9f7b778fe677fc287b38a1e686604885562",
        "rewardAddress": "stake_test1uzhr4agp2mq082xsndkqzvzt0n2mz38874sp95gg02rewcg0pslt3"
      }
    ]
  }
];
