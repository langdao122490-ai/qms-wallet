/** QMS Testnet M3 deployment (see docs/m3-deployment.json). Smart accounts are available on this chain only. */
export const QMS_M3 = {
  chainId: 19480,
  entryPoint: '0xc775bb5927f29d06e61384dfb26f7d88e06703a4',
  ecdsaVerifier: '0x03e090d575f8e4d38395581373c82d912c9aedbd',
  passkeyVerifier: '0x4640f3945f430adf6c09e37fb176ecb0cd1e42f6',
  smartAccountImplementation: '0x0ee8b8abfa9d155f62155ba5f959d92ca7d18009',
  factory: '0x4f242bdec1c98ab12aa2a3580914baa1cb7a243d',
  paymaster: '0xf65f20c67c64b63a06c72f942d3cde393bb0d2ca',
  verificationGasLimit: 1_200_000n,
  callGasLimit: 100_000n,
  preVerificationGas: 80_000n,
  paymasterVerificationGasLimit: 80_000n,
  paymasterPostOpGasLimit: 50_000n,
} as const;
