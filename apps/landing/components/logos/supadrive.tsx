import Image from "next/image";

import mark from "./supadrive-mark.png";

const Supadrive = ({ className }: { className?: string }) => (
  <Image src={mark} alt="" className={className} />
);

export default Supadrive;
