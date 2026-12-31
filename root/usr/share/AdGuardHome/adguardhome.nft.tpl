table inet adguardhome {
    chain prerouting {
        type nat hook prerouting priority dstnat; policy accept;

        iifname { __AGH_DEVICES__ } fib daddr type local udp dport 53 redirect to :__AGH_PORT__
        iifname { __AGH_DEVICES__ } fib daddr type local tcp dport 53 redirect to :__AGH_PORT__
    }
}
